/**
 * Feishu-Grade Unified Chat & Markdown Composer Engine
 *
 * Zero-dependency ES module usable on ANY contenteditable chat composer
 * (`attachFeishuChatComposer`) OR any `<textarea>` (`mountFeishuChatComposerOnTextarea`):
 *
 * - Dual-layer Markdown input triggers:
 *     Layer 1 (keydown Space / newline): zero-flicker immediate conversion
 *     Layer 2 (input / compositionend): bulletproof Chinese IME support
 *       (`1. `, `1、 `, `1。 `, `- `, `* `, `• `, `> `, `》 `, `# `, `## `, `### `,
 *        `[] `, `[ ] `, `[x] `, ```` ``` ```` + Space, plus inline `**bold**`, `*italic*`,
 *        `~~strike~~`, `` `code` ``)
 * - Handles ALL Chromium contenteditable DOM shapes: direct text nodes,
 *   multi-node IME fragments, `<br>` line breaks, literal `\n` inside `pre-wrap`
 *   text nodes, `<div>`/`<p>` wrapped lines, and element-offset carets.
 * - Ergonomic list/quote/heading/codeblock/checklist editing (`Shift+Enter` or `Enter`
 *   in multiline mode, `Backspace` unwrap at offset 0, `Tab` guard, click-to-toggle checklist).
 * - Clean bidirectional Markdown <-> DOM conversion (`markdownToComposerHtml` &
 *   `serializeComposerDomToMarkdown`) preserving atomic `@mention`, `/skill`, and
 *   inline attachment chips untouched.
 * - Active-format state detection + programmatic toolbar toggle API.
 */

const ZWS_RE = /[\u200B\uFEFF]/g;
const NBSP_RE = /\u00A0/g;

export const STRUCTURED_BLOCK_SELECTOR =
  'ol, ul, blockquote, pre, h1, h2, h3, .ac-md-todo';

const BLOCK_TAGS = new Set([
  'DIV',
  'P',
  'OL',
  'UL',
  'LI',
  'BLOCKQUOTE',
  'PRE',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
]);

const CHIP_SELECTOR = '.ac-inline-chip, .ac-inline-att-chip';

const BLOCK_LABELS = Object.freeze({
  ol: '有序列表',
  ul: '无序列表',
  todo: '待办清单',
  blockquote: '引用块',
  h1: '一级标题',
  h2: '二级标题',
  h3: '三级标题',
  codeblock: '代码块',
});

// ============================================================================
// 1. Pure Trigger Matchers (100% Unit-Testable, Zero DOM Dependency)
// ============================================================================

/**
 * Normalize raw text before caret for pattern matching.
 * Strips zero-width spaces and converts NBSP / ideographic space to ASCII space.
 */
export function normalizeTriggerText(raw) {
  return String(raw || '')
    .replace(ZWS_RE, '')
    .replace(/[\u00A0\u3000]/g, ' ');
}

/**
 * Match Feishu-style line-start block Markdown prefixes.
 *
 * Supported patterns:
 * - Ordered list:  `1.` / `1、` / `1。` (also `2.`, `3.`, etc.)
 * - Unordered list: `-` / `*` / `•`
 * - Checklist:     `[]` / `[ ]` / `[x]` / `[X]`
 * - Blockquote:    `>` / `》`
 * - Heading:       `#` / `##` / `###`
 * - Code block:    ```` ``` ```` or ```` ```lang ````
 *
 * @param {string} rawLinePrefix - Text from visual line start up to caret
 * @param {{ requireTrailingSpace?: boolean }} [opts]
 * @returns {null | { kind: 'ol', start: number } | { kind: 'ul' } | { kind: 'todo', checked: boolean } | { kind: 'blockquote' } | { kind: 'heading', level: 1|2|3 } | { kind: 'codeblock', lang: string }}
 */
export function matchBlockTrigger(rawLinePrefix, { requireTrailingSpace = false } = {}) {
  const norm = normalizeTriggerText(rawLinePrefix);
  if (!norm) return null;

  let core = norm;
  if (requireTrailingSpace) {
    if (!core.endsWith(' ')) return null;
    core = core.slice(0, -1);
    if (!core || core.endsWith(' ')) return null;
  }

  // Ordered list: 1. / 1、 / 1。 (support 1..999)
  const olMatch = core.match(/^([1-9]\d{0,2})[.、。]$/);
  if (olMatch) {
    return { kind: 'ol', start: parseInt(olMatch[1], 10) || 1 };
  }

  // Unordered list: - / * / •
  if (/^[-*•]$/.test(core)) {
    return { kind: 'ul' };
  }

  // Checklist: [] / [ ] / [x] / [X]
  const todoMatch = core.match(/^\[(\s?|[xX])\]$/);
  if (todoMatch) {
    return { kind: 'todo', checked: todoMatch[1].toLowerCase() === 'x' };
  }

  // Blockquote: > / 》
  if (/^[>》]$/.test(core)) {
    return { kind: 'blockquote' };
  }

  // Headings: # / ## / ###
  const headMatch = core.match(/^(#{1,3})$/);
  if (headMatch) {
    return { kind: 'heading', level: /** @type {1|2|3} */ (headMatch[1].length) };
  }

  // Fenced code block: ``` or ```lang
  const codeMatch = core.match(/^```([a-zA-Z0-9_+#.-]{0,20})$/);
  if (codeMatch) {
    return { kind: 'codeblock', lang: codeMatch[1] || '' };
  }

  return null;
}

/**
 * Match Feishu-style inline Markdown triggers immediately before caret.
 * Never crosses newline boundaries.
 *
 * @param {string} rawTextBeforeCaret
 * @param {{ requireTrailingSpace?: boolean }} [opts]
 * @returns {null | { kind: 'bold'|'strike'|'code'|'italic', tag: 'strong'|'s'|'code'|'em', content: string, matchLength: number }}
 */
export function matchInlineTrigger(rawTextBeforeCaret, { requireTrailingSpace = false } = {}) {
  const norm = normalizeTriggerText(rawTextBeforeCaret);
  if (!norm) return null;

  const lastNl = norm.lastIndexOf('\n');
  let seg = lastNl >= 0 ? norm.slice(lastNl + 1) : norm;
  const trailingSpaceLen = requireTrailingSpace ? 1 : 0;

  if (requireTrailingSpace) {
    if (!seg.endsWith(' ')) return null;
    seg = seg.slice(0, -1);
  }
  if (!seg) return null;

  // Bold: **text**
  const boldMatch = seg.match(/\*\*([^*\n]+?)\*\*$/);
  if (boldMatch && boldMatch[1].trim()) {
    return {
      kind: 'bold',
      tag: 'strong',
      content: boldMatch[1],
      matchLength: boldMatch[0].length + trailingSpaceLen,
    };
  }

  // Strikethrough: ~~text~~
  const strikeMatch = seg.match(/~~([^~\n]+?)~~$/);
  if (strikeMatch && strikeMatch[1].trim()) {
    return {
      kind: 'strike',
      tag: 's',
      content: strikeMatch[1],
      matchLength: strikeMatch[0].length + trailingSpaceLen,
    };
  }

  // Inline code: `code` (exclude triple backticks)
  const codeMatch = seg.match(/(^|[^`])`([^`\n]+?)`$/);
  if (codeMatch && codeMatch[2].trim()) {
    const tokenLen = codeMatch[0].length - (codeMatch[1] ? codeMatch[1].length : 0);
    return {
      kind: 'code',
      tag: 'code',
      content: codeMatch[2],
      matchLength: tokenLen + trailingSpaceLen,
    };
  }

  // Italic: *text* (opening * must not be preceded by *)
  const italicMatch = seg.match(/(^|[^*])\*([^*\n]+?)\*$/);
  if (italicMatch && italicMatch[2].trim()) {
    const tokenLen = italicMatch[0].length - (italicMatch[1] ? italicMatch[1].length : 0);
    return {
      kind: 'italic',
      tag: 'em',
      content: italicMatch[2],
      matchLength: tokenLen + trailingSpaceLen,
    };
  }

  return null;
}

// ============================================================================
// 2. Markdown -> Safe Feishu Composer HTML (Pure String, XSS-Safe, Zero <img>)
// ============================================================================

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderInlineMarkdownToHtml(rawText) {
  if (!rawText) return '';
  const codeSpans = [];
  let text = String(rawText).replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code class="ac-md-code">${escapeHtml(code)}</code>`);
    return `\uE000FCCODE${idx}\uE001`;
  });

  text = escapeHtml(text);
  text = text.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/~~([^~\n]+?)~~/g, '<s>$1</s>');
  text = text.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  text = text.replace(/\uE000FCCODE(\d+)\uE001/g, (_m, idx) => codeSpans[Number(idx)] || '');
  return text;
}

/**
 * Convert standard Markdown to safe Feishu composer HTML.
 * Never emits `<img>` or `<script>` tags.
 *
 * @param {string} md
 * @returns {string}
 */
export function markdownToComposerHtml(md) {
  if (md == null) return '';
  const normalized = String(md).replace(/\r\n?/g, '\n').replace(ZWS_RE, '');
  if (!normalized.trim()) return '';

  const lines = normalized.split('\n');
  const htmlParts = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fenceOpen = line.trim().match(/^```([a-zA-Z0-9_+#.-]{0,20})$/);
    if (fenceOpen) {
      const lang = fenceOpen[1] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && /^```/.test(lines[i].trim())) i += 1;
      const langAttr = lang ? ` data-lang="${escapeHtml(lang)}"` : '';
      const body = escapeHtml(codeLines.join('\n')) || '<br>';
      htmlParts.push(`<pre class="ac-md-pre"${langAttr}><code>${body}</code></pre>`);
      continue;
    }

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Heading: # / ## / ### (4-6 clamped to h3)
    const headMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headMatch) {
      const level = Math.min(3, headMatch[1].length);
      const inner = renderInlineMarkdownToHtml(headMatch[2].trim()) || '<br>';
      htmlParts.push(`<h${level} class="ac-md-h ac-md-h${level}">${inner}</h${level}>`);
      i += 1;
      continue;
    }

    // Blockquote: > ...
    if (/^>\s?/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        qLines.push(renderInlineMarkdownToHtml(lines[i].replace(/^>\s?/, '')));
        i += 1;
      }
      htmlParts.push(`<blockquote class="ac-md-quote">${qLines.join('<br>') || '<br>'}</blockquote>`);
      continue;
    }

    // Checklist: - [ ] / - [x]
    if (/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/.test(line)) {
      const items = [];
      while (i < lines.length) {
        const tm = lines[i].match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/);
        if (!tm) break;
        const checked = tm[1].toLowerCase() === 'x';
        const inner = renderInlineMarkdownToHtml(tm[2]) || '<br>';
        items.push(
          `<li class="ac-md-todo${checked ? ' is-done' : ''}" data-checked="${checked ? 'true' : 'false'}"><span class="ac-md-todo-box" contenteditable="false" role="checkbox" aria-checked="${checked ? 'true' : 'false'}" tabindex="-1"></span><span class="ac-md-todo-text">${inner}</span></li>`
        );
        i += 1;
      }
      htmlParts.push(`<ul class="ac-md-todo-list">${items.join('')}</ul>`);
      continue;
    }

    // Unordered list: - item / * item
    if (/^\s*[-*•]\s+(.*)$/.test(line)) {
      const items = [];
      while (i < lines.length) {
        const um = lines[i].match(/^\s*[-*•]\s+(.*)$/);
        if (!um || /^\[([ xX])\]/.test(um[1])) break;
        items.push(`<li>${renderInlineMarkdownToHtml(um[1]) || '<br>'}</li>`);
        i += 1;
      }
      htmlParts.push(`<ul class="ac-md-ul">${items.join('')}</ul>`);
      continue;
    }

    // Ordered list: 1. item
    const olFirst = line.match(/^\s*(\d+)\.\s+(.*)$/);
    if (olFirst) {
      const startNum = parseInt(olFirst[1], 10) || 1;
      const items = [];
      while (i < lines.length) {
        const om = lines[i].match(/^\s*\d+\.\s+(.*)$/);
        if (!om) break;
        items.push(`<li>${renderInlineMarkdownToHtml(om[1]) || '<br>'}</li>`);
        i += 1;
      }
      const startAttr = startNum > 1 ? ` start="${startNum}"` : '';
      htmlParts.push(`<ol class="ac-md-ol"${startAttr}>${items.join('')}</ol>`);
      continue;
    }

    // Plain paragraph line
    htmlParts.push(`<div>${renderInlineMarkdownToHtml(line) || '<br>'}</div>`);
    i += 1;
  }

  return htmlParts.join('');
}

// ============================================================================
// 3. DOM State & Clean Markdown Serialization
// ============================================================================

/**
 * Returns true if the composer contains any active structured block element
 * (ordered/unordered list, checklist, blockquote, heading, or code block).
 */
export function hasActiveStructuredBlock(composerEl) {
  if (!composerEl || typeof composerEl.querySelector !== 'function') return false;
  return Boolean(composerEl.querySelector(STRUCTURED_BLOCK_SELECTOR));
}

function isSentinelTrailingBr(brNode) {
  if (!brNode || brNode.nodeType !== 1 || brNode.tagName !== 'BR') return false;
  let sib = brNode.nextSibling;
  while (sib) {
    if (sib.nodeType === 3) {
      if (String(sib.textContent || '').replace(ZWS_RE, '') !== '') return false;
    } else if (sib.nodeType === 1) {
      return false;
    }
    sib = sib.nextSibling;
  }
  return true;
}

/**
 * Serialize a rich chat composer DOM tree to clean Markdown, delegating
 * atomic chips (`@mention`, `/skill`, inline attachments) to `onChip`.
 *
 * @param {HTMLElement|null} rootEl
 * @param {{ onChip?: (el: HTMLElement) => string|null|undefined }} [options]
 * @returns {string}
 */
export function serializeComposerDomToMarkdown(rootEl, { onChip } = {}) {
  if (!rootEl) return '';
  const parts = [];

  const ensureLineBreakBefore = () => {
    if (parts.length > 0 && !String(parts[parts.length - 1]).endsWith('\n')) {
      parts.push('\n');
    }
  };

  const serializeInlineChildren = (container, { ignoreTrailingBr = true } = {}) => {
    const localParts = [];
    const walkInline = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        const clean = String(node.textContent || '')
          .replace(ZWS_RE, '')
          .replace(NBSP_RE, ' ');
        if (clean) localParts.push(clean);
        return;
      }
      if (node.nodeType !== 1) return;
      if (typeof onChip === 'function') {
        const chipOut = onChip(node);
        if (typeof chipOut === 'string') {
          localParts.push(chipOut);
          return;
        }
      }
      const tag = node.tagName;
      if (tag === 'BR') {
        if (ignoreTrailingBr && node.parentNode === container && isSentinelTrailingBr(node)) {
          return;
        }
        localParts.push('\n');
        return;
      }
      if (tag === 'STRONG' || tag === 'B') {
        const inner = serializeInlineChildren(node, { ignoreTrailingBr: false });
        if (inner) localParts.push(`**${inner}**`);
        return;
      }
      if (tag === 'EM' || tag === 'I') {
        const inner = serializeInlineChildren(node, { ignoreTrailingBr: false });
        if (inner) localParts.push(`*${inner}*`);
        return;
      }
      if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') {
        const inner = serializeInlineChildren(node, { ignoreTrailingBr: false });
        if (inner) localParts.push(`~~${inner}~~`);
        return;
      }
      if (tag === 'CODE') {
        const inner = serializeInlineChildren(node, { ignoreTrailingBr: false });
        if (inner) localParts.push(`\`${inner}\``);
        return;
      }
      for (const child of node.childNodes) {
        walkInline(child);
      }
    };
    for (const child of container.childNodes) {
      walkInline(child);
    }
    return localParts.join('');
  };

  const walkBlock = (node) => {
    if (!node) return;
    if (node.nodeType === 3) {
      const clean = String(node.textContent || '')
        .replace(ZWS_RE, '')
        .replace(NBSP_RE, ' ');
      if (clean) parts.push(clean);
      return;
    }
    if (node.nodeType !== 1) return;

    if (typeof onChip === 'function') {
      const chipOut = onChip(node);
      if (typeof chipOut === 'string') {
        parts.push(chipOut);
        return;
      }
    }

    const tag = node.tagName;

    if (tag === 'BR') {
      if (node.parentNode === rootEl && isSentinelTrailingBr(node) && parts.length === 0) {
        return;
      }
      parts.push('\n');
      return;
    }

    if (tag === 'STRONG' || tag === 'B') {
      const inner = serializeInlineChildren(node, { ignoreTrailingBr: false });
      if (inner) parts.push(`**${inner}**`);
      return;
    }
    if (tag === 'EM' || tag === 'I') {
      const inner = serializeInlineChildren(node, { ignoreTrailingBr: false });
      if (inner) parts.push(`*${inner}*`);
      return;
    }
    if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') {
      const inner = serializeInlineChildren(node, { ignoreTrailingBr: false });
      if (inner) parts.push(`~~${inner}~~`);
      return;
    }
    if (tag === 'CODE') {
      const inner = serializeInlineChildren(node, { ignoreTrailingBr: false });
      if (inner) parts.push(`\`${inner}\``);
      return;
    }

    // Headings: H1 - H4
    if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4') {
      const level = Number(tag.slice(1)) || 2;
      const content = serializeInlineChildren(node, { ignoreTrailingBr: true }).trim();
      if (content) {
        ensureLineBreakBefore();
        parts.push(`${'#'.repeat(level)} ${content}\n`);
      }
      return;
    }

    // Fenced code block: PRE
    if (tag === 'PRE') {
      const lang = String(node.getAttribute('data-lang') || '').trim();
      const codeChild = node.querySelector('code') || node;
      const rawCode = String(codeChild.textContent || '')
        .replace(ZWS_RE, '')
        .replace(NBSP_RE, ' ')
        .replace(/\r\n?/g, '\n')
        .replace(/\n$/, '');
      if (rawCode.trim() || rawCode.includes('\n')) {
        ensureLineBreakBefore();
        parts.push(`\`\`\`${lang}\n${rawCode}\n\`\`\`\n`);
      }
      return;
    }

    // Blockquote
    if (tag === 'BLOCKQUOTE') {
      const inner = serializeInlineChildren(node, { ignoreTrailingBr: true });
      const lines = inner.replace(/\r\n?/g, '\n').split('\n');
      const hasAny = lines.some((l) => l.trim() !== '');
      if (hasAny) {
        ensureLineBreakBefore();
        const quoted = lines.map((l) => `> ${l}`).join('\n');
        parts.push(`${quoted}\n`);
      }
      return;
    }

    // Standalone todo item (fallback if outside ul)
    if (node.classList?.contains('ac-md-todo')) {
      const checked =
        node.getAttribute('data-checked') === 'true' || node.classList.contains('is-done');
      const textHost = node.querySelector('.ac-md-todo-text') || node;
      const itemText = serializeInlineChildren(textHost, { ignoreTrailingBr: true }).trim();
      if (itemText) {
        ensureLineBreakBefore();
        parts.push(`- [${checked ? 'x' : ' '}] ${itemText}\n`);
      }
      return;
    }

    // Lists: OL / UL / Todo List
    if (tag === 'OL' || tag === 'UL') {
      const isTodoList = node.classList?.contains('ac-md-todo-list');
      const startAttr = tag === 'OL' ? parseInt(node.getAttribute('start') || '1', 10) : 1;
      let idx = Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1;

      for (const child of node.childNodes) {
        if (child.nodeType === 1 && child.tagName === 'LI') {
          const isTodoItem = isTodoList || child.classList?.contains('ac-md-todo');
          if (isTodoItem) {
            const checked =
              child.getAttribute('data-checked') === 'true' || child.classList?.contains('is-done');
            const textHost = child.querySelector('.ac-md-todo-text') || child;
            const itemText = serializeInlineChildren(textHost, { ignoreTrailingBr: true }).trim();
            if (itemText) {
              ensureLineBreakBefore();
              parts.push(`- [${checked ? 'x' : ' '}] ${itemText}\n`);
            }
          } else {
            const itemText = serializeInlineChildren(child, { ignoreTrailingBr: true }).trim();
            if (itemText) {
              ensureLineBreakBefore();
              parts.push(tag === 'OL' ? `${idx++}. ${itemText}\n` : `- ${itemText}\n`);
            }
          }
        } else {
          walkBlock(child);
        }
      }
      return;
    }

    // Generic block container: DIV / P
    if (tag === 'DIV' || tag === 'P') {
      ensureLineBreakBefore();
      const hasOnlyBr =
        node.childNodes.length === 1 &&
        node.firstChild.nodeType === 1 &&
        node.firstChild.tagName === 'BR';
      if (hasOnlyBr) {
        parts.push('\n');
        return;
      }
      for (const child of node.childNodes) {
        if (child.nodeType === 1 && child.tagName === 'BR' && isSentinelTrailingBr(child)) {
          continue;
        }
        walkBlock(child);
      }
      if (parts.length > 0 && !String(parts[parts.length - 1]).endsWith('\n')) {
        parts.push('\n');
      }
      return;
    }

    // Other inline elements
    for (const child of node.childNodes) {
      walkBlock(child);
    }
  };

  for (const child of rootEl.childNodes) {
    walkBlock(child);
  }

  return parts
    .join('')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ============================================================================
// 4. DOM Caret & Visual-Line Inspection Helpers
// ============================================================================

function getCollapsedCaretIn(composerEl) {
  const doc = composerEl.ownerDocument || document;
  const win = doc.defaultView || window;
  const sel = win.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  if (!composerEl.contains(range.startContainer)) return null;
  return { sel, range };
}

function setCaret(sel, node, offset) {
  const doc = node.ownerDocument || document;
  const r = doc.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
}

function setCaretAtStart(sel, el) {
  if (!el) return;
  if (el.firstChild && el.firstChild.nodeType === 3) {
    setCaret(sel, el.firstChild, 0);
  } else {
    setCaret(sel, el, 0);
  }
}

function setCaretAtEnd(sel, el) {
  if (!el) return;
  const doc = el.ownerDocument || document;
  const r = doc.createRange();
  r.selectNodeContents(el);
  r.collapse(false);
  sel.removeAllRanges();
  sel.addRange(r);
}

function isNodeEmptyOfVisibleContent(el) {
  if (!el) return true;
  if (el.querySelector?.(CHIP_SELECTOR)) return false;
  const plain = String(el.textContent || '')
    .replace(ZWS_RE, '')
    .replace(NBSP_RE, ' ')
    .trim();
  return plain === '';
}

function isCaretAtLogicalStartOf(range, containerEl) {
  if (!range || !containerEl || !containerEl.contains(range.startContainer)) return false;
  const doc = containerEl.ownerDocument || document;
  const pre = doc.createRange();
  pre.setStart(containerEl, 0);
  pre.setEnd(range.startContainer, range.startOffset);
  const frag = pre.cloneContents();
  if (frag.querySelector?.(CHIP_SELECTOR)) return false;
  const text = String(frag.textContent || '').replace(ZWS_RE, '');
  return text.length === 0;
}

/**
 * Normalize an element-level caret (e.g. `(composer, 1)` right after a text node,
 * which Chromium frequently emits after `compositionend`) to `(textNode, len)`.
 */
function resolveTextCaretPoint(composerEl, range) {
  const node = range.startContainer;
  const offset = range.startOffset;

  if (node.nodeType === 3) {
    return { node, offset };
  }
  if (node.nodeType === 1 && offset > 0) {
    let prev = node.childNodes[offset - 1];
    while (prev && prev.nodeType === 3 && String(prev.textContent || '') === '') {
      prev = prev.previousSibling;
    }
    if (prev && prev.nodeType === 3 && composerEl.contains(prev)) {
      return { node: prev, offset: prev.textContent.length };
    }
  }
  return null;
}

/**
 * Extract the contiguous text on the current visual line immediately preceding the caret.
 */
function extractLineBeforeCaret(composerEl, range, { requireVisualLineStart = true } = {}) {
  const pt = resolveTextCaretPoint(composerEl, range);
  if (!pt) return null;

  const { node: endNode, offset: endOffset } = pt;
  const segments = [];
  let startNode = endNode;
  let startOffset = 0;
  let hitNewlineInText = false;
  let newlineNode = null;
  let newlineIndex = -1;

  const curBefore = String(endNode.textContent || '').slice(0, endOffset);
  const curNl = curBefore.lastIndexOf('\n');
  if (curNl >= 0) {
    segments.unshift(curBefore.slice(curNl + 1));
    startNode = endNode;
    startOffset = curNl + 1;
    hitNewlineInText = true;
    newlineNode = endNode;
    newlineIndex = curNl;
  } else {
    segments.unshift(curBefore);
    startNode = endNode;
    startOffset = 0;

    let prev = endNode.previousSibling;
    while (prev) {
      if (prev.nodeType === 3) {
        const txt = String(prev.textContent || '');
        const nl = txt.lastIndexOf('\n');
        if (nl >= 0) {
          segments.unshift(txt.slice(nl + 1));
          startNode = prev;
          startOffset = nl + 1;
          hitNewlineInText = true;
          newlineNode = prev;
          newlineIndex = nl;
          break;
        }
        segments.unshift(txt);
        startNode = prev;
        startOffset = 0;
        prev = prev.previousSibling;
        continue;
      }
      if (prev.nodeType === 1) {
        const t = prev.tagName;
        if (t === 'BR' || BLOCK_TAGS.has(t)) {
          break;
        }
        if (requireVisualLineStart) return null;
        break;
      }
      prev = prev.previousSibling;
    }

    if (requireVisualLineStart && !hitNewlineInText && !prev) {
      const parent = startNode.parentNode;
      if (parent && parent !== composerEl) {
        const ptTag = parent.tagName;
        if (ptTag !== 'DIV' && ptTag !== 'P') {
          let cur = parent;
          while (cur && cur !== composerEl) {
            let pSib = cur.previousSibling;
            while (pSib) {
              if (pSib.nodeType === 3) {
                if (String(pSib.textContent || '').replace(ZWS_RE, '') !== '') return null;
              } else if (pSib.nodeType === 1) {
                if (pSib.tagName === 'BR' || BLOCK_TAGS.has(pSib.tagName)) break;
                return null;
              }
              pSib = pSib.previousSibling;
            }
            const up = cur.parentNode;
            if (!up || up === composerEl || up.tagName === 'DIV' || up.tagName === 'P') break;
            cur = up;
          }
        }
      }
    }
  }

  return {
    text: segments.join(''),
    startNode,
    startOffset,
    endNode,
    endOffset,
    hitNewlineInText,
    newlineNode,
    newlineIndex,
  };
}

function createTodoItemElement(doc, checked = false) {
  const li = doc.createElement('li');
  li.className = checked ? 'ac-md-todo is-done' : 'ac-md-todo';
  li.setAttribute('data-checked', checked ? 'true' : 'false');

  const box = doc.createElement('span');
  box.className = 'ac-md-todo-box';
  box.setAttribute('contenteditable', 'false');
  box.setAttribute('role', 'checkbox');
  box.setAttribute('aria-checked', checked ? 'true' : 'false');
  box.setAttribute('tabindex', '-1');

  const textSpan = doc.createElement('span');
  textSpan.className = 'ac-md-todo-text';

  li.appendChild(box);
  li.appendChild(textSpan);
  return li;
}

function createStructuredBlock(trigger, doc) {
  let wrapperEl;
  let focusTarget;

  if (trigger.kind === 'ol') {
    wrapperEl = doc.createElement('ol');
    wrapperEl.className = 'ac-md-ol';
    if (trigger.start && trigger.start > 1) {
      wrapperEl.setAttribute('start', String(trigger.start));
    }
    focusTarget = doc.createElement('li');
    wrapperEl.appendChild(focusTarget);
  } else if (trigger.kind === 'ul') {
    wrapperEl = doc.createElement('ul');
    wrapperEl.className = 'ac-md-ul';
    focusTarget = doc.createElement('li');
    wrapperEl.appendChild(focusTarget);
  } else if (trigger.kind === 'todo') {
    wrapperEl = doc.createElement('ul');
    wrapperEl.className = 'ac-md-todo-list';
    const li = createTodoItemElement(doc, Boolean(trigger.checked));
    wrapperEl.appendChild(li);
    focusTarget = li.querySelector('.ac-md-todo-text');
  } else if (trigger.kind === 'blockquote') {
    wrapperEl = doc.createElement('blockquote');
    wrapperEl.className = 'ac-md-quote';
    focusTarget = wrapperEl;
  } else if (trigger.kind === 'heading') {
    const level = trigger.level === 1 ? 1 : trigger.level === 3 ? 3 : 2;
    wrapperEl = doc.createElement(`h${level}`);
    wrapperEl.className = `ac-md-h ac-md-h${level}`;
    focusTarget = wrapperEl;
  } else if (trigger.kind === 'codeblock') {
    wrapperEl = doc.createElement('pre');
    wrapperEl.className = 'ac-md-pre';
    if (trigger.lang) {
      wrapperEl.setAttribute('data-lang', trigger.lang);
    }
    focusTarget = doc.createElement('code');
    wrapperEl.appendChild(focusTarget);
  } else {
    return null;
  }

  wrapperEl.classList.add('is-md-fresh');
  setTimeout(() => wrapperEl.classList.remove('is-md-fresh'), 240);

  return { wrapperEl, focusTarget };
}

function flashBlockFresh(el) {
  if (!el || !el.classList) return;
  el.classList.remove('is-md-fresh');
  el.classList.add('is-md-fresh');
  setTimeout(() => el.classList.remove('is-md-fresh'), 240);
}

function normalizeEmptyComposer(composerEl, sel) {
  if (hasActiveStructuredBlock(composerEl)) return false;
  if (!isNodeEmptyOfVisibleContent(composerEl)) return false;
  composerEl.innerHTML = '';
  if (sel) {
    setCaret(sel, composerEl, 0);
  }
  return true;
}

// ============================================================================
// 5. Shared Feishu Compact Format Toolbar Helpers
// ============================================================================

const FMT_ICONS = Object.freeze({
  ol: `<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="10" x2="21" y1="6" y2="6"/><line x1="10" x2="21" y1="12" y2="12"/><line x1="10" x2="21" y1="18" y2="18"/><path d="M4 6h1v4"/><path d="M4 10h2"/><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"/></svg>`,
  ul: `<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="9" x2="21" y1="6" y2="6"/><line x1="9" x2="21" y1="12" y2="12"/><line x1="9" x2="21" y1="18" y2="18"/><circle cx="4.5" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="4.5" cy="18" r="1.2" fill="currentColor" stroke="none"/></svg>`,
  todo: `<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="7" height="7" rx="1.6"/><path d="m5.5 8 1.3 1.3 2.5-2.6"/><line x1="13.5" x2="21" y1="8" y2="8"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.6"/><line x1="13.5" x2="21" y1="17" y2="17"/></svg>`,
  blockquote: `<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6v12"/><line x1="8" x2="20" y1="8" y2="8"/><line x1="8" x2="18" y1="12" y2="12"/><line x1="8" x2="15" y1="16" y2="16"/></svg>`,
  codeblock: `<svg width="13.5" height="13.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`,
});

export function renderFeishuFormatBarHtml({ idPrefix = 'acComposerFmt', compact = false } = {}) {
  return `
    <div class="fc-fmt-bar${compact ? ' is-compact' : ''}" id="${idPrefix}Bar" role="toolbar" aria-label="飞书格式工具">
      <button type="button" class="fc-fmt-btn" data-fc-fmt="ol" title="有序列表（输入 1. + 空格 或 Ctrl+Shift+7）" aria-label="有序列表">${FMT_ICONS.ol}</button>
      <button type="button" class="fc-fmt-btn" data-fc-fmt="ul" title="无序列表（输入 - + 空格 或 Ctrl+Shift+8）" aria-label="无序列表">${FMT_ICONS.ul}</button>
      <button type="button" class="fc-fmt-btn" data-fc-fmt="todo" title="待办清单（输入 [] + 空格）" aria-label="待办清单">${FMT_ICONS.todo}</button>
      <button type="button" class="fc-fmt-btn" data-fc-fmt="blockquote" title="引用块（输入 > + 空格 或 Ctrl+Shift+9）" aria-label="引用块">${FMT_ICONS.blockquote}</button>
      <button type="button" class="fc-fmt-btn" data-fc-fmt="codeblock" title="代码块（输入 \`\`\` + 空格）" aria-label="代码块">${FMT_ICONS.codeblock}</button>
      <button type="button" class="fc-fmt-badge" id="${idPrefix}Badge" data-fc-fmt="clear-block" hidden title="点击退出当前格式块（也可在行首按 Backspace 退出）"></button>
    </div>
  `.trim();
}

export function syncFeishuFormatBarState(barEl, fmtState) {
  if (!barEl) return;
  const block = fmtState?.block || '';
  const label = fmtState?.label || '';
  barEl.querySelectorAll('[data-fc-fmt]').forEach((btn) => {
    const cmd = btn.getAttribute('data-fc-fmt');
    if (cmd === 'clear-block') return;
    btn.classList.toggle('is-active', Boolean(cmd && cmd === block));
    btn.setAttribute('aria-pressed', cmd && cmd === block ? 'true' : 'false');
  });
  const badge = barEl.querySelector('.fc-fmt-badge');
  if (badge) {
    if (label) {
      badge.hidden = false;
      badge.textContent = `${label} ×`;
    } else {
      badge.hidden = true;
      badge.textContent = '';
    }
  }
}

export function bindFeishuFormatBar(barEl, controller) {
  if (!barEl || !controller) return () => {};
  const onMouseDown = (e) => {
    if (e.target?.closest?.('[data-fc-fmt]')) {
      e.preventDefault(); // Preserve composer focus & selection!
    }
  };
  const onClick = (e) => {
    const btn = e.target?.closest?.('[data-fc-fmt]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const cmd = btn.getAttribute('data-fc-fmt');
    if (cmd) controller.applyFormat(cmd);
  };
  barEl.addEventListener('mousedown', onMouseDown);
  barEl.addEventListener('click', onClick);
  return () => {
    barEl.removeEventListener('mousedown', onMouseDown);
    barEl.removeEventListener('click', onClick);
  };
}

// ============================================================================
// 6. Core Contenteditable Feishu Composer Controller
// ============================================================================

/**
 * Attach Feishu-grade Markdown rich editing behavior to a contenteditable composer.
 *
 * @param {HTMLElement} composerEl
 * @param {{
 *   enterToSend?: boolean,
 *   placeholder?: string,
 *   shouldSkipKeydown?: (e: KeyboardEvent) => boolean,
 *   onStateChange?: (composerEl: HTMLElement) => void,
 *   onChange?: (markdown: string, composerEl: HTMLElement) => void,
 *   onSend?: () => void,
 *   onEscape?: (e: KeyboardEvent) => void,
 *   onCtrlEnter?: (e: KeyboardEvent) => void,
 *   onPasteFiles?: (files: File[], e: ClipboardEvent) => boolean|void,
 *   onActiveFormatChange?: (state: { block: string, inline: Record<string, boolean>, label: string }) => void,
 *   onCompositionChange?: (composing: boolean) => void,
 * }} [options]
 */
export function attachFeishuChatComposer(composerEl, options = {}) {
  if (!composerEl) {
    return {
      destroy() {},
      getActiveFormatState() {
        return { block: '', inline: {}, label: '' };
      },
      applyFormat() {
        return false;
      },
      syncFormatState() {},
      insertPlainText() {},
      isComposing() {
        return false;
      },
    };
  }

  const {
    enterToSend = true,
    placeholder,
    shouldSkipKeydown = () => false,
    onStateChange = () => {},
    onChange,
    onSend = () => {},
    onEscape,
    onCtrlEnter,
    onPasteFiles,
    onActiveFormatChange = () => {},
    onCompositionChange = () => {},
  } = options;

  const doc = composerEl.ownerDocument || document;
  const win = doc.defaultView || window;

  if (typeof placeholder === 'string') {
    composerEl.setAttribute('data-placeholder', placeholder);
  }
  composerEl.classList.add('feishu-composer');

  let destroyed = false;
  let composing = false;
  let suppressNextInputTrigger = false;
  let lastBeforeInputType = '';
  let lastFormatSig = '';

  function notifyState() {
    onStateChange(composerEl);
    if (typeof onChange === 'function') {
      onChange(serializeComposerDomToMarkdown(composerEl), composerEl);
    }
    syncFormatState();
  }

  function getActiveFormatState() {
    const empty = {
      block: '',
      inline: { bold: false, italic: false, strike: false, code: false },
      label: '',
    };
    const sel = win.getSelection();
    if (!sel || sel.rangeCount === 0) return empty;
    const range = sel.getRangeAt(0);
    if (!composerEl.contains(range.startContainer)) return empty;

    const anchorEl =
      range.startContainer.nodeType === 1
        ? range.startContainer
        : range.startContainer.parentElement;
    if (!anchorEl || !composerEl.contains(anchorEl)) return empty;

    let block = '';
    const preEl = anchorEl.closest('pre');
    const todoEl = anchorEl.closest('.ac-md-todo');
    const liEl = anchorEl.closest('li');
    const bqEl = anchorEl.closest('blockquote');
    const hEl = anchorEl.closest('h1, h2, h3');

    if (preEl && composerEl.contains(preEl)) {
      block = 'codeblock';
    } else if (todoEl && composerEl.contains(todoEl)) {
      block = 'todo';
    } else if (liEl && composerEl.contains(liEl)) {
      const parentList = liEl.parentElement;
      if (parentList?.tagName === 'OL') block = 'ol';
      else if (parentList?.tagName === 'UL') {
        block = parentList.classList.contains('ac-md-todo-list') ? 'todo' : 'ul';
      }
    } else if (bqEl && composerEl.contains(bqEl)) {
      block = 'blockquote';
    } else if (hEl && composerEl.contains(hEl)) {
      block = hEl.tagName.toLowerCase();
    }

    const inline = {
      bold: Boolean(anchorEl.closest('strong, b') && composerEl.contains(anchorEl.closest('strong, b'))),
      italic: Boolean(anchorEl.closest('em, i') && composerEl.contains(anchorEl.closest('em, i'))),
      strike: Boolean(
        anchorEl.closest('s, del, strike') && composerEl.contains(anchorEl.closest('s, del, strike'))
      ),
      code: Boolean(
        !preEl && anchorEl.closest('code') && composerEl.contains(anchorEl.closest('code'))
      ),
    };

    return {
      block,
      inline,
      label: BLOCK_LABELS[block] || '',
    };
  }

  function syncFormatState() {
    const state = getActiveFormatState();
    const sig = `${state.block}|${state.inline.bold ? 1 : 0}${state.inline.italic ? 1 : 0}${state.inline.strike ? 1 : 0}${state.inline.code ? 1 : 0}`;
    if (sig !== lastFormatSig) {
      lastFormatSig = sig;
      onActiveFormatChange(state);
    }
  }

  function tryApplyBlockTrigger({ requireTrailingSpace = false, allowCodeblockOnly = false } = {}) {
    const caret = getCollapsedCaretIn(composerEl);
    if (!caret) return false;
    const { sel, range } = caret;

    const anchorEl =
      range.startContainer.nodeType === 1
        ? range.startContainer
        : range.startContainer.parentElement;
    if (!anchorEl || !composerEl.contains(anchorEl)) return false;

    const existingBlock = anchorEl.closest('li, blockquote, pre, h1, h2, h3, .ac-md-todo');
    if (existingBlock && composerEl.contains(existingBlock)) return false;

    const lineInfo = extractLineBeforeCaret(composerEl, range, { requireVisualLineStart: true });
    if (!lineInfo) return false;

    const trigger = matchBlockTrigger(lineInfo.text, { requireTrailingSpace });
    if (!trigger) return false;
    if (allowCodeblockOnly && trigger.kind !== 'codeblock') return false;

    const created = createStructuredBlock(trigger, doc);
    if (!created) return false;
    const { wrapperEl, focusTarget } = created;

    const restTextFull = String(lineInfo.endNode.textContent || '').slice(lineInfo.endOffset);
    let sameLineRestText = restTextFull;
    let nextLineAfterText = '';
    const restNlIdx = restTextFull.indexOf('\n');
    if (restNlIdx >= 0) {
      sameLineRestText = restTextFull.slice(0, restNlIdx);
      nextLineAfterText = restTextFull.slice(restNlIdx + 1);
    }

    const delRange = doc.createRange();
    if (lineInfo.hitNewlineInText && lineInfo.newlineNode) {
      delRange.setStart(lineInfo.newlineNode, lineInfo.newlineIndex);
    } else {
      delRange.setStart(lineInfo.startNode, lineInfo.startOffset);
    }
    delRange.setEnd(lineInfo.endNode, lineInfo.endOffset);
    delRange.deleteContents();

    if (sameLineRestText) {
      focusTarget.appendChild(doc.createTextNode(sameLineRestText));
    }

    const insertionAnchor = delRange.startContainer;
    const insertionOffset = delRange.startOffset;

    let splitHostNode = null;
    if (insertionAnchor.nodeType === 3) {
      const fullAfterDelete = String(insertionAnchor.textContent || '');
      const beforePart = fullAfterDelete.slice(0, insertionOffset);
      insertionAnchor.textContent = beforePart;
      splitHostNode = insertionAnchor;
    }

    let cursorSib = splitHostNode
      ? splitHostNode.nextSibling
      : insertionAnchor.nodeType === 1
        ? insertionAnchor.childNodes[insertionOffset] || null
        : null;

    if (restNlIdx < 0) {
      while (cursorSib) {
        const nextSib = cursorSib.nextSibling;
        if (cursorSib.nodeType === 1) {
          const st = cursorSib.tagName;
          if (st === 'BR') {
            cursorSib.remove();
            break;
          }
          if (BLOCK_TAGS.has(st)) {
            break;
          }
        }
        focusTarget.appendChild(cursorSib);
        cursorSib = nextSib;
      }
    }

    if (!focusTarget.firstChild) {
      focusTarget.appendChild(doc.createElement('br'));
    }

    const parentEl =
      insertionAnchor.nodeType === 1 ? insertionAnchor : insertionAnchor.parentElement;
    const lineContainer =
      parentEl && parentEl !== composerEl && (parentEl.tagName === 'DIV' || parentEl.tagName === 'P')
        ? parentEl
        : null;

    if (lineContainer && lineContainer.parentNode) {
      const containerEmpty = isNodeEmptyOfVisibleContent(lineContainer);
      if (containerEmpty && !nextLineAfterText) {
        lineContainer.parentNode.replaceChild(wrapperEl, lineContainer);
      } else {
        const hasLeadingContent =
          (splitHostNode && String(splitHostNode.textContent || '').replace(ZWS_RE, '') !== '') ||
          (() => {
            let p = splitHostNode ? splitHostNode.previousSibling : null;
            while (p) {
              if (p.nodeType === 3 && String(p.textContent || '').replace(ZWS_RE, '') !== '') {
                return true;
              }
              if (p.nodeType === 1 && p.tagName !== 'BR') return true;
              p = p.previousSibling;
            }
            return false;
          })();

        if (!hasLeadingContent) {
          if (splitHostNode && splitHostNode.textContent === '') splitHostNode.remove();
          lineContainer.parentNode.insertBefore(wrapperEl, lineContainer);
          if (nextLineAfterText) {
            lineContainer.insertBefore(doc.createTextNode(nextLineAfterText), lineContainer.firstChild);
          } else if (isNodeEmptyOfVisibleContent(lineContainer)) {
            lineContainer.remove();
          }
        } else {
          if (splitHostNode) {
            const prev = splitHostNode.previousSibling;
            if (splitHostNode.textContent === '') splitHostNode.remove();
            if (prev && prev.nodeType === 1 && prev.tagName === 'BR') prev.remove();
          }
          lineContainer.parentNode.insertBefore(wrapperEl, lineContainer.nextSibling);
          if (nextLineAfterText) {
            const afterDiv = doc.createElement('div');
            afterDiv.appendChild(doc.createTextNode(nextLineAfterText));
            wrapperEl.parentNode.insertBefore(afterDiv, wrapperEl.nextSibling);
          }
        }
      }
    } else if (splitHostNode && splitHostNode.parentNode) {
      const parent = splitHostNode.parentNode;
      if (String(splitHostNode.textContent || '') === '') {
        const prev = splitHostNode.previousSibling;
        parent.insertBefore(wrapperEl, splitHostNode);
        splitHostNode.remove();
        if (prev && prev.nodeType === 1 && prev.tagName === 'BR') {
          prev.remove();
        }
      } else {
        parent.insertBefore(wrapperEl, splitHostNode.nextSibling);
      }
      if (nextLineAfterText) {
        parent.insertBefore(doc.createTextNode(nextLineAfterText), wrapperEl.nextSibling);
      }
    } else {
      const refNode =
        insertionAnchor.nodeType === 1 ? insertionAnchor.childNodes[insertionOffset] || null : null;
      const targetParent = insertionAnchor.nodeType === 1 ? insertionAnchor : composerEl;
      targetParent.insertBefore(wrapperEl, refNode);
      if (nextLineAfterText) {
        targetParent.insertBefore(doc.createTextNode(nextLineAfterText), wrapperEl.nextSibling);
      }
    }

    if (wrapperEl.previousSibling?.nodeType === 3 && wrapperEl.previousSibling.textContent === '') {
      wrapperEl.previousSibling.remove();
    }

    setCaretAtStart(sel, focusTarget);
    notifyState();
    return true;
  }

  function tryApplyInlineTrigger({ requireTrailingSpace = false } = {}) {
    const caret = getCollapsedCaretIn(composerEl);
    if (!caret) return false;
    const { sel, range } = caret;

    const anchorEl =
      range.startContainer.nodeType === 1
        ? range.startContainer
        : range.startContainer.parentElement;
    if (!anchorEl || !composerEl.contains(anchorEl)) return false;

    if (anchorEl.closest('code, pre') && composerEl.contains(anchorEl.closest('code, pre'))) {
      return false;
    }

    const lineInfo = extractLineBeforeCaret(composerEl, range, { requireVisualLineStart: false });
    if (!lineInfo || !lineInfo.text) return false;

    const match = matchInlineTrigger(lineInfo.text, { requireTrailingSpace });
    if (!match) return false;

    let remaining = match.matchLength;
    let curNode = lineInfo.endNode;
    let curOff = lineInfo.endOffset;

    while (curNode && remaining > 0) {
      if (curNode.nodeType === 3) {
        const txt = String(curNode.textContent || '');
        let i = curOff;
        while (i > 0 && remaining > 0) {
          i -= 1;
          const ch = txt[i];
          if (ch !== '\u200B' && ch !== '\uFEFF') {
            remaining -= 1;
          }
        }
        curOff = i;
        if (remaining === 0) break;
      }
      curNode = curNode.previousSibling;
      curOff = curNode && curNode.nodeType === 3 ? String(curNode.textContent || '').length : 0;
    }

    if (!curNode || remaining > 0) return false;

    const replaceRange = doc.createRange();
    replaceRange.setStart(curNode, curOff);
    replaceRange.setEnd(lineInfo.endNode, lineInfo.endOffset);
    replaceRange.deleteContents();

    const formattedEl = doc.createElement(match.tag);
    if (match.kind === 'code') {
      formattedEl.className = 'ac-md-code';
    }
    formattedEl.textContent = match.content;

    const trailingSpace = doc.createTextNode('\u00A0');
    replaceRange.insertNode(trailingSpace);
    replaceRange.insertNode(formattedEl);

    setCaret(sel, trailingSpace, trailingSpace.textContent.length);
    notifyState();
    return true;
  }

  function unwrapBlockAtStart(blockEl, sel) {
    if (!blockEl || !composerEl.contains(blockEl)) return false;

    const isTodoItem = blockEl.classList?.contains('ac-md-todo');
    const isLi = blockEl.tagName === 'LI';
    const isPre = blockEl.tagName === 'PRE';

    const contentFrag = doc.createDocumentFragment();
    if (isTodoItem) {
      const textHost = blockEl.querySelector('.ac-md-todo-text');
      if (textHost) {
        while (textHost.firstChild) contentFrag.appendChild(textHost.firstChild);
      }
    } else if (isPre) {
      const codeHost = blockEl.querySelector('code') || blockEl;
      const raw = String(codeHost.textContent || '').replace(ZWS_RE, '');
      if (raw) contentFrag.appendChild(doc.createTextNode(raw));
    } else {
      while (blockEl.firstChild) contentFrag.appendChild(blockEl.firstChild);
    }

    const plainDiv = doc.createElement('div');
    plainDiv.appendChild(contentFrag);
    if (!plainDiv.firstChild) {
      plainDiv.appendChild(doc.createElement('br'));
    }

    if (isLi) {
      const listEl = blockEl.parentElement;
      if (!listEl || !listEl.parentNode) return false;
      const items = Array.from(listEl.children).filter((c) => c.tagName === 'LI');
      const idx = items.indexOf(blockEl);

      if (items.length <= 1) {
        listEl.parentNode.replaceChild(plainDiv, listEl);
      } else if (idx === 0) {
        blockEl.remove();
        listEl.parentNode.insertBefore(plainDiv, listEl);
      } else if (idx === items.length - 1) {
        blockEl.remove();
        listEl.parentNode.insertBefore(plainDiv, listEl.nextSibling);
      } else {
        const afterList = doc.createElement(listEl.tagName.toLowerCase());
        afterList.className = listEl.className;
        for (let i = idx + 1; i < items.length; i += 1) {
          afterList.appendChild(items[i]);
        }
        blockEl.remove();
        listEl.parentNode.insertBefore(plainDiv, listEl.nextSibling);
        listEl.parentNode.insertBefore(afterList, plainDiv.nextSibling);
      }
    } else if (blockEl.parentNode) {
      blockEl.parentNode.replaceChild(plainDiv, blockEl);
    }

    suppressNextInputTrigger = true;
    if (!normalizeEmptyComposer(composerEl, sel)) {
      setCaretAtStart(sel, plainDiv);
    }
    notifyState();
    return true;
  }

  function handleStructuredBackspace(e) {
    const caret = getCollapsedCaretIn(composerEl);
    if (!caret) return false;
    const { sel, range } = caret;

    const anchorEl =
      range.startContainer.nodeType === 1
        ? range.startContainer
        : range.startContainer.parentElement;
    if (!anchorEl || !composerEl.contains(anchorEl)) return false;

    const todoEl = anchorEl.closest('.ac-md-todo');
    if (todoEl && composerEl.contains(todoEl)) {
      const textHost = todoEl.querySelector('.ac-md-todo-text') || todoEl;
      if (isCaretAtLogicalStartOf(range, textHost)) {
        e.preventDefault();
        return unwrapBlockAtStart(todoEl, sel);
      }
      return false;
    }

    const liEl = anchorEl.closest('li');
    if (liEl && composerEl.contains(liEl)) {
      if (isCaretAtLogicalStartOf(range, liEl)) {
        e.preventDefault();
        return unwrapBlockAtStart(liEl, sel);
      }
      return false;
    }

    const preEl = anchorEl.closest('pre');
    if (preEl && composerEl.contains(preEl)) {
      const codeHost = preEl.querySelector('code') || preEl;
      if (isCaretAtLogicalStartOf(range, codeHost)) {
        e.preventDefault();
        return unwrapBlockAtStart(preEl, sel);
      }
      return false;
    }

    const bqEl = anchorEl.closest('blockquote');
    if (bqEl && composerEl.contains(bqEl)) {
      if (isCaretAtLogicalStartOf(range, bqEl)) {
        e.preventDefault();
        return unwrapBlockAtStart(bqEl, sel);
      }
      return false;
    }

    const hEl = anchorEl.closest('h1, h2, h3');
    if (hEl && composerEl.contains(hEl)) {
      if (isCaretAtLogicalStartOf(range, hEl)) {
        e.preventDefault();
        return unwrapBlockAtStart(hEl, sel);
      }
      return false;
    }

    return false;
  }

  function handleStructuredNewline(e) {
    if (tryApplyBlockTrigger({ requireTrailingSpace: false, allowCodeblockOnly: true })) {
      e.preventDefault();
      return true;
    }

    const caret = getCollapsedCaretIn(composerEl);
    if (!caret) return false;
    const { sel, range } = caret;

    const anchorEl =
      range.startContainer.nodeType === 1
        ? range.startContainer
        : range.startContainer.parentElement;
    if (!anchorEl || !composerEl.contains(anchorEl)) return false;

    // 1. Checklist item (.ac-md-todo)
    const todoEl = anchorEl.closest('.ac-md-todo');
    if (todoEl && composerEl.contains(todoEl)) {
      e.preventDefault();
      const textHost = todoEl.querySelector('.ac-md-todo-text') || todoEl;
      const listEl = todoEl.parentElement;
      if (isNodeEmptyOfVisibleContent(textHost) && listEl && listEl.parentNode) {
        return unwrapBlockAtStart(todoEl, sel);
      }
      const afterRange = doc.createRange();
      afterRange.setStart(range.startContainer, range.startOffset);
      afterRange.setEnd(textHost, textHost.childNodes.length);
      const trailingFrag = afterRange.extractContents();

      const nextTodo = createTodoItemElement(doc, false);
      const nextTextHost = nextTodo.querySelector('.ac-md-todo-text');
      nextTextHost.appendChild(trailingFrag);
      if (!nextTextHost.firstChild) nextTextHost.appendChild(doc.createElement('br'));
      if (!textHost.firstChild) textHost.appendChild(doc.createElement('br'));

      todoEl.parentNode?.insertBefore(nextTodo, todoEl.nextSibling);
      setCaretAtStart(sel, nextTextHost);
      notifyState();
      return true;
    }

    // 2. Ordered / Unordered list item (<li>)
    const liEl = anchorEl.closest('li');
    if (liEl && composerEl.contains(liEl)) {
      e.preventDefault();
      const listEl = liEl.parentElement;
      if (isNodeEmptyOfVisibleContent(liEl) && listEl && listEl.parentNode) {
        const exitDiv = doc.createElement('div');
        exitDiv.appendChild(doc.createElement('br'));
        const items = Array.from(listEl.children).filter((c) => c.tagName === 'LI');
        if (items.length <= 1) {
          listEl.parentNode.replaceChild(exitDiv, listEl);
        } else {
          const idx = items.indexOf(liEl);
          if (idx === items.length - 1) {
            liEl.remove();
            listEl.parentNode.insertBefore(exitDiv, listEl.nextSibling);
          } else {
            const afterList = doc.createElement(listEl.tagName.toLowerCase());
            afterList.className = listEl.className;
            for (let i = idx + 1; i < items.length; i += 1) {
              afterList.appendChild(items[i]);
            }
            liEl.remove();
            listEl.parentNode.insertBefore(exitDiv, listEl.nextSibling);
            listEl.parentNode.insertBefore(afterList, exitDiv.nextSibling);
          }
        }
        if (!normalizeEmptyComposer(composerEl, sel)) {
          setCaret(sel, exitDiv, 0);
        }
        notifyState();
        return true;
      }

      const afterRange = doc.createRange();
      afterRange.setStart(range.startContainer, range.startOffset);
      afterRange.setEnd(liEl, liEl.childNodes.length);
      const trailingFrag = afterRange.extractContents();

      const nextLi = doc.createElement('li');
      nextLi.appendChild(trailingFrag);
      if (!nextLi.textContent && !nextLi.querySelector(`br, ${CHIP_SELECTOR}`)) {
        nextLi.appendChild(doc.createElement('br'));
      }
      if (!liEl.textContent && !liEl.querySelector(`br, ${CHIP_SELECTOR}`)) {
        liEl.appendChild(doc.createElement('br'));
      }
      liEl.parentNode?.insertBefore(nextLi, liEl.nextSibling);
      setCaretAtStart(sel, nextLi);
      notifyState();
      return true;
    }

    // 3. Heading
    const hEl = anchorEl.closest('h1, h2, h3');
    if (hEl && composerEl.contains(hEl) && hEl.parentNode) {
      e.preventDefault();
      const afterRange = doc.createRange();
      afterRange.setStart(range.startContainer, range.startOffset);
      afterRange.setEnd(hEl, hEl.childNodes.length);
      const trailingFrag = afterRange.extractContents();

      const nextDiv = doc.createElement('div');
      nextDiv.appendChild(trailingFrag);
      if (!nextDiv.firstChild) nextDiv.appendChild(doc.createElement('br'));
      if (!hEl.firstChild) hEl.appendChild(doc.createElement('br'));

      hEl.parentNode.insertBefore(nextDiv, hEl.nextSibling);
      setCaretAtStart(sel, nextDiv);
      notifyState();
      return true;
    }

    // 4. Blockquote
    const bqEl = anchorEl.closest('blockquote');
    if (bqEl && composerEl.contains(bqEl) && bqEl.parentNode) {
      e.preventDefault();
      if (isNodeEmptyOfVisibleContent(bqEl)) {
        return unwrapBlockAtStart(bqEl, sel);
      }

      const afterRange = doc.createRange();
      afterRange.setStart(range.startContainer, range.startOffset);
      afterRange.setEnd(bqEl, bqEl.childNodes.length);
      const afterText = String(afterRange.toString() || '').replace(ZWS_RE, '');
      const isAtEnd = afterText === '' && !afterRange.cloneContents().querySelector?.(CHIP_SELECTOR);

      if (isAtEnd) {
        const lastMeaningful = (() => {
          let cur = bqEl.lastChild;
          while (cur && cur.nodeType === 3 && String(cur.textContent || '') === '') {
            cur = cur.previousSibling;
          }
          return cur;
        })();
        const prevMeaningful = lastMeaningful?.previousSibling;
        if (
          lastMeaningful?.nodeType === 1 &&
          lastMeaningful.tagName === 'BR' &&
          prevMeaningful?.nodeType === 1 &&
          prevMeaningful.tagName === 'BR'
        ) {
          lastMeaningful.remove();
          prevMeaningful.remove();
          const exitDiv = doc.createElement('div');
          exitDiv.appendChild(doc.createElement('br'));
          bqEl.parentNode.insertBefore(exitDiv, bqEl.nextSibling);
          setCaret(sel, exitDiv, 0);
          notifyState();
          return true;
        }
      }

      const br = doc.createElement('br');
      range.insertNode(br);
      if (isAtEnd) {
        const sentinel = doc.createElement('br');
        br.parentNode.insertBefore(sentinel, br.nextSibling);
        setCaret(sel, br.parentNode, Array.prototype.indexOf.call(br.parentNode.childNodes, sentinel));
      } else {
        setCaret(sel, br.parentNode, Array.prototype.indexOf.call(br.parentNode.childNodes, br) + 1);
      }
      notifyState();
      return true;
    }

    // 5. Fenced Code Block
    const preEl = anchorEl.closest('pre');
    if (preEl && composerEl.contains(preEl) && preEl.parentNode) {
      e.preventDefault();
      const codeHost = preEl.querySelector('code') || preEl;
      if (isNodeEmptyOfVisibleContent(codeHost)) {
        return unwrapBlockAtStart(preEl, sel);
      }

      if (codeHost.childNodes.length === 1 && codeHost.firstChild.tagName === 'BR') {
        codeHost.innerHTML = '';
      }

      const preRange = doc.createRange();
      preRange.setStart(codeHost, 0);
      preRange.setEnd(range.startContainer, range.startOffset);
      const beforeText = preRange.toString();

      const afterRange = doc.createRange();
      afterRange.setStart(range.startContainer, range.startOffset);
      afterRange.setEnd(codeHost, codeHost.childNodes.length);
      const afterText = afterRange.toString();

      if (afterText === '' && beforeText.endsWith('\n')) {
        codeHost.textContent = beforeText.slice(0, -1);
        const exitDiv = doc.createElement('div');
        exitDiv.appendChild(doc.createElement('br'));
        preEl.parentNode.insertBefore(exitDiv, preEl.nextSibling);
        setCaret(sel, exitDiv, 0);
        notifyState();
        return true;
      }

      const nlNode = doc.createTextNode('\n');
      range.insertNode(nlNode);
      setCaret(sel, nlNode, 1);
      notifyState();
      return true;
    }

    return false;
  }

  function toggleInlineCode() {
    const sel = win.getSelection();
    if (!sel || sel.rangeCount === 0) return false;
    const range = sel.getRangeAt(0);
    if (!composerEl.contains(range.startContainer)) return false;

    const anchorEl =
      range.startContainer.nodeType === 1
        ? range.startContainer
        : range.startContainer.parentElement;
    const existingCode = anchorEl?.closest?.('code');
    if (existingCode && composerEl.contains(existingCode) && !existingCode.closest('pre')) {
      const txt = doc.createTextNode(existingCode.textContent || '');
      existingCode.parentNode?.replaceChild(txt, existingCode);
      setCaret(sel, txt, txt.textContent.length);
      notifyState();
      return true;
    }

    if (sel.isCollapsed) return false;
    const text = range.toString();
    if (!text) return false;
    const codeEl = doc.createElement('code');
    codeEl.className = 'ac-md-code';
    codeEl.textContent = text;
    const sp = doc.createTextNode('\u00A0');
    range.deleteContents();
    range.insertNode(sp);
    range.insertNode(codeEl);
    setCaret(sel, sp, sp.textContent.length);
    notifyState();
    return true;
  }

  function insertPlainText(plainText) {
    const text = String(plainText || '');
    composerEl.focus();
    const sel = win.getSelection();
    if (sel && sel.rangeCount > 0 && composerEl.contains(sel.getRangeAt(0).startContainer)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const node = doc.createTextNode(text);
      range.insertNode(node);
      setCaret(sel, node, node.textContent.length);
    } else {
      const node = doc.createTextNode(text);
      composerEl.appendChild(node);
      if (sel) setCaret(sel, node, node.textContent.length);
    }
    notifyState();
  }

  function applyFormat(cmd) {
    composerEl.focus();

    if (cmd === 'bold') {
      doc.execCommand('bold', false);
      notifyState();
      return true;
    }
    if (cmd === 'italic') {
      doc.execCommand('italic', false);
      notifyState();
      return true;
    }
    if (cmd === 'strike') {
      doc.execCommand('strikeThrough', false);
      notifyState();
      return true;
    }
    if (cmd === 'code') {
      return toggleInlineCode();
    }

    const sel = win.getSelection();
    if (!sel) return false;
    if (sel.rangeCount === 0 || !composerEl.contains(sel.getRangeAt(0).startContainer)) {
      setCaretAtEnd(sel, composerEl);
    }

    const range = sel.getRangeAt(0);
    const anchorEl =
      range.startContainer.nodeType === 1
        ? range.startContainer
        : range.startContainer.parentElement;

    const normalizedCmd = cmd === 'quote' ? 'blockquote' : cmd === 'heading' ? 'h2' : cmd;
    const curState = getActiveFormatState();

    if (
      normalizedCmd === 'clear-block' ||
      (curState.block && curState.block === normalizedCmd)
    ) {
      const targetBlock =
        anchorEl?.closest?.('.ac-md-todo') ||
        anchorEl?.closest?.('li') ||
        anchorEl?.closest?.('pre') ||
        anchorEl?.closest?.('blockquote') ||
        anchorEl?.closest?.('h1, h2, h3');
      if (targetBlock && composerEl.contains(targetBlock)) {
        return unwrapBlockAtStart(targetBlock, sel);
      }
      return false;
    }

    const otherBlock =
      anchorEl?.closest?.('.ac-md-todo') ||
      anchorEl?.closest?.('li') ||
      anchorEl?.closest?.('pre') ||
      anchorEl?.closest?.('blockquote') ||
      anchorEl?.closest?.('h1, h2, h3');
    if (otherBlock && composerEl.contains(otherBlock)) {
      unwrapBlockAtStart(otherBlock, sel);
    }

    const triggerMap = {
      ol: { kind: 'ol', start: 1 },
      ul: { kind: 'ul' },
      todo: { kind: 'todo', checked: false },
      blockquote: { kind: 'blockquote' },
      h1: { kind: 'heading', level: 1 },
      h2: { kind: 'heading', level: 2 },
      h3: { kind: 'heading', level: 3 },
      codeblock: { kind: 'codeblock', lang: '' },
    };
    const trigger = triggerMap[normalizedCmd];
    if (!trigger) return false;

    const created = createStructuredBlock(trigger, doc);
    if (!created) return false;
    const { wrapperEl, focusTarget } = created;

    const curSel = win.getSelection();
    const curRange = curSel && curSel.rangeCount > 0 ? curSel.getRangeAt(0) : null;

    if (!curRange || composerEl.childNodes.length === 0) {
      focusTarget.appendChild(doc.createElement('br'));
      composerEl.appendChild(wrapperEl);
      setCaretAtStart(curSel, focusTarget);
      notifyState();
      return true;
    }

    const curAnchor =
      curRange.startContainer.nodeType === 1
        ? curRange.startContainer
        : curRange.startContainer.parentElement;
    const lineDiv =
      curAnchor &&
      curAnchor !== composerEl &&
      (curAnchor.tagName === 'DIV' || curAnchor.tagName === 'P')
        ? curAnchor
        : null;

    if (lineDiv && lineDiv.parentNode) {
      while (lineDiv.firstChild) {
        focusTarget.appendChild(lineDiv.firstChild);
      }
      if (!focusTarget.firstChild) focusTarget.appendChild(doc.createElement('br'));
      lineDiv.parentNode.replaceChild(wrapperEl, lineDiv);
      setCaretAtStart(curSel, focusTarget);
      notifyState();
      return true;
    }

    const refNode =
      curRange.startContainer.nodeType === 3
        ? curRange.startContainer
        : curRange.startContainer.childNodes[curRange.startOffset] || null;

    if (!refNode) {
      focusTarget.appendChild(doc.createElement('br'));
      composerEl.appendChild(wrapperEl);
      setCaretAtStart(curSel, focusTarget);
      notifyState();
      return true;
    }

    let lineStart = refNode;
    while (lineStart.previousSibling) {
      const p = lineStart.previousSibling;
      if (p.nodeType === 1 && (p.tagName === 'BR' || BLOCK_TAGS.has(p.tagName))) {
        break;
      }
      lineStart = p;
    }
    const prevBr =
      lineStart.previousSibling?.nodeType === 1 && lineStart.previousSibling.tagName === 'BR'
        ? lineStart.previousSibling
        : null;

    const parent = lineStart.parentNode || composerEl;
    parent.insertBefore(wrapperEl, lineStart);

    let cursor = lineStart;
    while (cursor) {
      const next = cursor.nextSibling;
      if (cursor.nodeType === 1) {
        if (cursor.tagName === 'BR') {
          cursor.remove();
          break;
        }
        if (BLOCK_TAGS.has(cursor.tagName)) {
          break;
        }
      }
      focusTarget.appendChild(cursor);
      cursor = next;
    }
    if (prevBr) prevBr.remove();
    if (!focusTarget.firstChild) focusTarget.appendChild(doc.createElement('br'));

    setCaretAtStart(curSel, focusTarget);
    flashBlockFresh(wrapperEl);
    notifyState();
    return true;
  }

  // ── Event Listeners ──────────────────────────────────────────────────────

  const onCompositionStart = () => {
    composing = true;
    onCompositionChange(true);
  };

  const onCompositionEnd = () => {
    composing = false;
    onCompositionChange(false);
    if (destroyed || suppressNextInputTrigger) {
      suppressNextInputTrigger = false;
      return;
    }
    const runImeCheck = () => {
      if (destroyed || composing) return;
      if (tryApplyBlockTrigger({ requireTrailingSpace: true })) return;
      tryApplyInlineTrigger({ requireTrailingSpace: true });
    };
    if (!tryApplyBlockTrigger({ requireTrailingSpace: true })) {
      if (!tryApplyInlineTrigger({ requireTrailingSpace: true })) {
        queueMicrotask(runImeCheck);
      }
    }
  };

  const onCompositionCancel = () => {
    composing = false;
    onCompositionChange(false);
  };

  const onBeforeInput = (e) => {
    lastBeforeInputType = String(e.inputType || '');
    if (
      lastBeforeInputType.startsWith('delete') ||
      lastBeforeInputType === 'historyUndo' ||
      lastBeforeInputType === 'insertFromPaste'
    ) {
      suppressNextInputTrigger = true;
    } else if (
      lastBeforeInputType === 'insertText' ||
      lastBeforeInputType === 'insertFromComposition' ||
      lastBeforeInputType === 'insertCompositionText'
    ) {
      suppressNextInputTrigger = false;
    }
  };

  const onInput = (e) => {
    if (destroyed) return;
    const inputType = String(e?.inputType || lastBeforeInputType || '');
    lastBeforeInputType = '';

    if (composing || e?.isComposing) {
      syncFormatState();
      return;
    }

    const isDeletionOrUndo =
      suppressNextInputTrigger ||
      inputType.startsWith('delete') ||
      inputType === 'historyUndo' ||
      inputType === 'insertFromPaste';

    suppressNextInputTrigger = false;

    if (!isDeletionOrUndo) {
      if (tryApplyBlockTrigger({ requireTrailingSpace: true })) return;
      if (tryApplyInlineTrigger({ requireTrailingSpace: true })) return;
    }

    // Keep empty placeholder crisp when user deletes all text
    if (!hasActiveStructuredBlock(composerEl) && isNodeEmptyOfVisibleContent(composerEl)) {
      if (composerEl.innerHTML !== '') composerEl.innerHTML = '';
    }

    notifyState();
  };

  const onPaste = (e) => {
    if (typeof onPasteFiles === 'function') {
      const items = Array.from(e.clipboardData?.items || []);
      let files = items
        .filter((it) => it && it.kind === 'file')
        .map((it) => it.getAsFile())
        .filter(Boolean);
      if (!files.length && e.clipboardData?.files?.length) {
        files = Array.from(e.clipboardData.files).filter(Boolean);
      }
      if (files.length && onPasteFiles(files, e) !== false) {
        e.preventDefault();
        return;
      }
    }
    // Only intercept plain-text paste if caller opted into managed paste (when onPasteFiles is set)
    if (typeof onPasteFiles === 'function') {
      e.preventDefault();
      const plain = e.clipboardData?.getData('text/plain') || '';
      if (plain) insertPlainText(plain);
    }
  };

  const onClick = (e) => {
    const todoBox = e.target?.closest?.('.ac-md-todo-box');
    if (todoBox && composerEl.contains(todoBox)) {
      e.preventDefault();
      e.stopPropagation();
      const li = todoBox.closest('.ac-md-todo');
      if (li) {
        const nextChecked = li.getAttribute('data-checked') !== 'true';
        li.setAttribute('data-checked', nextChecked ? 'true' : 'false');
        li.classList.toggle('is-done', nextChecked);
        todoBox.setAttribute('aria-checked', nextChecked ? 'true' : 'false');
        notifyState();
        composerEl.focus();
      }
    }
  };

  const onKeydown = (e) => {
    if (destroyed) return;
    if (shouldSkipKeydown(e)) return;

    const isIme = Boolean(e.isComposing || e.keyCode === 229 || composing);

    if (e.key === 'Escape' && typeof onEscape === 'function') {
      onEscape(e);
      if (e.defaultPrevented) return;
    }

    // Tab guard inside lists / code blocks
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const caret = getCollapsedCaretIn(composerEl);
      if (caret) {
        const anchorEl =
          caret.range.startContainer.nodeType === 1
            ? caret.range.startContainer
            : caret.range.startContainer.parentElement;
        const preEl = anchorEl?.closest?.('pre');
        if (preEl && composerEl.contains(preEl)) {
          e.preventDefault();
          const sp = doc.createTextNode('  ');
          caret.range.insertNode(sp);
          setCaret(caret.sel, sp, 2);
          notifyState();
          return;
        }
        const liEl = anchorEl?.closest?.('li, .ac-md-todo');
        if (liEl && composerEl.contains(liEl)) {
          e.preventDefault();
          return;
        }
      }
    }

    // Backspace at offset 0 of any structured block unwraps cleanly
    if (e.key === 'Backspace' && !isIme) {
      if (handleStructuredBackspace(e)) return;
    }

    // Enter handling: chat mode (Enter sends, Shift+Enter newline/list) vs multiline mode (Enter newline/list)
    const isEnterKey =
      e.key === 'Enter' || e.code === 'NumpadEnter' || (e.keyCode === 13 && !e.isComposing);
    if (isEnterKey) {
      if ((e.ctrlKey || e.metaKey) && typeof onCtrlEnter === 'function') {
        composing = false;
        onCompositionChange(false);
        e.preventDefault();
        onCtrlEnter(e);
        return;
      }
      if (isIme) return;
      if (enterToSend) {
        if (e.shiftKey) {
          if (handleStructuredNewline(e)) return;
          return;
        }
        if (!e.altKey) {
          e.preventDefault();
          onSend();
          return;
        }
      } else {
        // Multiline form / document mode: Enter continues/exits lists, quotes, headings, codeblocks
        if (handleStructuredNewline(e)) return;
        return;
      }
    }

    // Feishu keyboard shortcuts
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const k = String(e.key || '').toLowerCase();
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
      if (k === 'x' && e.shiftKey) {
        e.preventDefault();
        applyFormat('strike');
        return;
      }
      if (k === 'e' && !e.shiftKey) {
        if (toggleInlineCode()) {
          e.preventDefault();
          return;
        }
      }
      if (e.shiftKey && (k === '7' || e.code === 'Digit7')) {
        e.preventDefault();
        applyFormat('ol');
        return;
      }
      if (e.shiftKey && (k === '8' || e.code === 'Digit8')) {
        e.preventDefault();
        applyFormat('ul');
        return;
      }
      if (e.shiftKey && (k === '9' || e.code === 'Digit9')) {
        e.preventDefault();
        applyFormat('blockquote');
        return;
      }
    }

    // Layer 1 (zero-flicker Space trigger when not composing)
    if (
      (e.key === ' ' || e.code === 'Space') &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !isIme
    ) {
      if (tryApplyBlockTrigger({ requireTrailingSpace: false })) {
        e.preventDefault();
        return;
      }
      if (tryApplyInlineTrigger({ requireTrailingSpace: false })) {
        e.preventDefault();
        return;
      }
    }
  };

  const onSelectionChange = () => {
    if (destroyed) return;
    syncFormatState();
  };

  const onBlur = () => {
    composing = false;
    onCompositionChange(false);
  };

  composerEl.addEventListener('compositionstart', onCompositionStart);
  composerEl.addEventListener('compositionend', onCompositionEnd);
  composerEl.addEventListener('compositioncancel', onCompositionCancel);
  composerEl.addEventListener('beforeinput', onBeforeInput);
  composerEl.addEventListener('input', onInput);
  if (typeof onPasteFiles === 'function') {
    composerEl.addEventListener('paste', onPaste);
  }
  composerEl.addEventListener('click', onClick);
  composerEl.addEventListener('keydown', onKeydown);
  composerEl.addEventListener('keyup', onSelectionChange);
  composerEl.addEventListener('mouseup', onSelectionChange);
  composerEl.addEventListener('focus', onSelectionChange);
  composerEl.addEventListener('blur', onBlur);
  doc.addEventListener('selectionchange', onSelectionChange);

  syncFormatState();

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      composerEl.removeEventListener('compositionstart', onCompositionStart);
      composerEl.removeEventListener('compositionend', onCompositionEnd);
      composerEl.removeEventListener('compositioncancel', onCompositionCancel);
      composerEl.removeEventListener('beforeinput', onBeforeInput);
      composerEl.removeEventListener('input', onInput);
      if (typeof onPasteFiles === 'function') {
        composerEl.removeEventListener('paste', onPaste);
      }
      composerEl.removeEventListener('click', onClick);
      composerEl.removeEventListener('keydown', onKeydown);
      composerEl.removeEventListener('keyup', onSelectionChange);
      composerEl.removeEventListener('mouseup', onSelectionChange);
      composerEl.removeEventListener('focus', onSelectionChange);
      composerEl.removeEventListener('blur', onBlur);
      doc.removeEventListener('selectionchange', onSelectionChange);
    },
    getActiveFormatState,
    applyFormat,
    syncFormatState,
    insertPlainText,
    isComposing() {
      return composing;
    },
  };
}

// ============================================================================
// 7. Drop-in `<textarea>` Adapter (`mountFeishuChatComposerOnTextarea`)
// ============================================================================

/**
 * Mount the unified Feishu-grade composer transparently over any `<textarea>`,
 * keeping `textarea.value`, native `input` events, and form submission 100% synced.
 *
 * @param {HTMLTextAreaElement} textareaEl
 * @param {{
 *   variant?: 'chat'|'drawer'|'inbox'|'btw'|'default'|'compact',
 *   enterToSend?: boolean,
 *   showFormatBar?: boolean,
 *   placeholder?: string,
 *   minHeight?: string,
 *   maxHeight?: string,
 *   onSend?: (md: string) => void,
 *   onChange?: (md: string) => void,
 *   onEscape?: (e: KeyboardEvent) => void,
 *   onCtrlEnter?: (e: KeyboardEvent) => void,
 *   onPasteFiles?: (files: File[], e: ClipboardEvent) => boolean|void,
 * }} [options]
 */
export function mountFeishuChatComposerOnTextarea(textareaEl, options = {}) {
  if (!textareaEl || textareaEl.tagName !== 'TEXTAREA') return null;
  if (textareaEl._feishuComposer) {
    textareaEl._feishuComposer.updateOptions?.(options);
    return textareaEl._feishuComposer;
  }

  const doc = textareaEl.ownerDocument || document;
  const win = doc.defaultView || window;

  const {
    variant = 'default',
    enterToSend = false,
    showFormatBar = false,
    placeholder = textareaEl.getAttribute('placeholder') || '',
    minHeight = '',
    maxHeight = '',
    onSend,
    onSubmit,
    onChange,
    onEscape,
    onCtrlEnter,
    onPasteFiles,
  } = options;

  const callbacks = {
    onSend: typeof onSend === 'function' ? onSend : typeof onSubmit === 'function' ? onSubmit : null,
    onChange: typeof onChange === 'function' ? onChange : null,
    onEscape: typeof onEscape === 'function' ? onEscape : null,
    onCtrlEnter: typeof onCtrlEnter === 'function' ? onCtrlEnter : null,
    onPasteFiles: typeof onPasteFiles === 'function' ? onPasteFiles : null,
  };

  const protoDesc = Object.getOwnPropertyDescriptor(
    win.HTMLTextAreaElement?.prototype || HTMLTextAreaElement.prototype,
    'value'
  );
  const getNativeValue = () => (protoDesc?.get ? protoDesc.get.call(textareaEl) : textareaEl.value);
  const setNativeValue = (val) => {
    if (protoDesc?.set) protoDesc.set.call(textareaEl, val);
    else textareaEl.value = val;
  };

  let syncingFromEditor = false;
  let destroyed = false;

  const wrapEl = doc.createElement('div');
  wrapEl.className = `fc-ta-wrap is-${variant}`;
  if (textareaEl.disabled) wrapEl.classList.add('is-disabled');

  const editorEl = doc.createElement('div');
  editorEl.className = `feishu-composer ac-rich-composer fc-ta-editor is-${variant}`;
  editorEl.setAttribute('contenteditable', textareaEl.disabled || textareaEl.readOnly ? 'false' : 'true');
  editorEl.setAttribute('role', 'textbox');
  editorEl.setAttribute('aria-multiline', 'true');
  editorEl.setAttribute('spellcheck', 'false');
  editorEl.setAttribute('data-placeholder', placeholder);
  if (textareaEl.id) {
    editorEl.setAttribute('data-for-textarea', textareaEl.id);
  }
  if (minHeight) editorEl.style.minHeight = minHeight;
  if (maxHeight) editorEl.style.maxHeight = maxHeight;

  wrapEl.appendChild(editorEl);

  let formatBarEl = null;
  if (showFormatBar) {
    const tpl = doc.createElement('template');
    tpl.innerHTML = renderFeishuFormatBarHtml({
      idPrefix: `fcFmt_${Math.random().toString(36).slice(2, 7)}`,
      compact: true,
    });
    formatBarEl = tpl.content.firstElementChild;
    if (formatBarEl) {
      const barWrap = doc.createElement('div');
      barWrap.className = 'fc-ta-bar';
      barWrap.appendChild(formatBarEl);
      wrapEl.appendChild(barWrap);
    }
  }

  // Strip native `required` while the source textarea is hidden so HTML5 form
  // validation never silently blocks form submission with "An invalid form control is not focusable".
  if (textareaEl.hasAttribute('required')) {
    textareaEl.dataset.fcWasRequired = '1';
    textareaEl.removeAttribute('required');
  }

  // Insert wrapper right after textarea and hide original textarea cleanly
  textareaEl.classList.add('fc-source-hidden');
  textareaEl.parentNode?.insertBefore(wrapEl, textareaEl.nextSibling);

  // Hydrate initial value
  const initialMd = String(getNativeValue() || '');
  if (initialMd) {
    editorEl.innerHTML = markdownToComposerHtml(initialMd);
  }

  function syncToTextarea({ silent = false } = {}) {
    if (destroyed) return '';
    const md = serializeComposerDomToMarkdown(editorEl);
    syncingFromEditor = true;
    try {
      const prev = getNativeValue();
      if (prev !== md) {
        setNativeValue(md);
      }
    } finally {
      syncingFromEditor = false;
    }
    if (!silent) {
      textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
      if (typeof callbacks.onChange === 'function') callbacks.onChange(md);
    }
    return md;
  }

  function setMarkdown(md, { silent = false } = {}) {
    const str = String(md ?? '');
    editorEl.innerHTML = str ? markdownToComposerHtml(str) : '';
    syncingFromEditor = true;
    try {
      setNativeValue(str);
    } finally {
      syncingFromEditor = false;
    }
    if (!silent) {
      textareaEl.dispatchEvent(new Event('input', { bubbles: true }));
      if (typeof callbacks.onChange === 'function') callbacks.onChange(str);
    }
    controller.syncFormatState();
  }

  // Intercept programmatic `textareaEl.value = '...'` (e.g. clearing input after send or restoring draft)
  Object.defineProperty(textareaEl, 'value', {
    configurable: true,
    get() {
      return getNativeValue();
    },
    set(nextVal) {
      const str = String(nextVal ?? '');
      setNativeValue(str);
      if (!syncingFromEditor && !destroyed) {
        editorEl.innerHTML = str ? markdownToComposerHtml(str) : '';
        controller?.syncFormatState?.();
      }
    },
  });

  // Forward programmatic `textareaEl.focus()` to the rich editor surface
  const origFocus = textareaEl.focus.bind(textareaEl);
  textareaEl.focus = () => {
    if (destroyed) {
      origFocus();
      return;
    }
    editorEl.focus();
  };

  const controller = attachFeishuChatComposer(editorEl, {
    enterToSend,
    placeholder,
    onStateChange: () => {
      syncToTextarea({ silent: false });
    },
    onSend: () => {
      const md = syncToTextarea({ silent: true });
      if (typeof callbacks.onSend === 'function') {
        callbacks.onSend(md);
      } else {
        textareaEl.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
        );
      }
    },
    onEscape: (e) => {
      if (typeof callbacks.onEscape === 'function') callbacks.onEscape(e);
    },
    onCtrlEnter: (e) => {
      const md = syncToTextarea({ silent: true });
      if (typeof callbacks.onCtrlEnter === 'function') {
        callbacks.onCtrlEnter(e, md);
      } else if (typeof callbacks.onSend === 'function') {
        callbacks.onSend(md);
      }
    },
    onPasteFiles: (files, e) => {
      if (typeof callbacks.onPasteFiles === 'function') {
        return callbacks.onPasteFiles(files, e);
      }
      // Re-dispatch paste event onto textarea so parent delegated paste handlers still catch images
      const hasFile = files.length > 0;
      if (!hasFile) return false;
      return false;
    },
    onActiveFormatChange: (fmtState) => {
      if (formatBarEl) syncFeishuFormatBarState(formatBarEl, fmtState);
    },
  });

  const unbindFormatBar = formatBarEl ? bindFeishuFormatBar(formatBarEl, controller) : () => {};

  // Auto-cleanup when wrapper is removed from DOM (e.g., modal closed or view switched)
  let detachObserver = null;
  if (typeof MutationObserver !== 'undefined' && doc.body) {
    detachObserver = new MutationObserver(() => {
      if (!wrapEl.isConnected || !textareaEl.isConnected) {
        api.destroy();
      }
    });
    detachObserver.observe(doc.body, { childList: true, subtree: true });
  }

  const api = {
    wrapEl,
    editorEl,
    formatBarEl,
    controller,
    getMarkdown() {
      return serializeComposerDomToMarkdown(editorEl);
    },
    setMarkdown,
    insertTextAtCaret(text) {
      controller.insertPlainText(text);
    },
    focus({ atEnd = false } = {}) {
      editorEl.focus();
      if (atEnd) {
        const sel = win.getSelection();
        if (sel) setCaretAtEnd(sel, editorEl);
      }
    },
    clear({ silent = false } = {}) {
      setMarkdown('', { silent });
    },
    setDisabled(disabled) {
      const isOff = Boolean(disabled);
      editorEl.setAttribute('contenteditable', isOff ? 'false' : 'true');
      wrapEl.classList.toggle('is-disabled', isOff);
    },
    setPlaceholder(nextPlaceholder) {
      editorEl.setAttribute('data-placeholder', String(nextPlaceholder || ''));
    },
    updateOptions(nextOptions = {}) {
      if (!nextOptions || typeof nextOptions !== 'object') return;
      if (typeof nextOptions.onSend === 'function') {
        callbacks.onSend = nextOptions.onSend;
      } else if (typeof nextOptions.onSubmit === 'function') {
        callbacks.onSend = nextOptions.onSubmit;
      }
      if (typeof nextOptions.onChange === 'function') {
        callbacks.onChange = nextOptions.onChange;
      }
      if (typeof nextOptions.onEscape === 'function') {
        callbacks.onEscape = nextOptions.onEscape;
      }
      if (typeof nextOptions.onCtrlEnter === 'function') {
        callbacks.onCtrlEnter = nextOptions.onCtrlEnter;
      }
      if (typeof nextOptions.onPasteFiles === 'function') {
        callbacks.onPasteFiles = nextOptions.onPasteFiles;
      }
      if (typeof nextOptions.placeholder === 'string' && nextOptions.placeholder) {
        editorEl.setAttribute('data-placeholder', nextOptions.placeholder);
      }
      if (typeof nextOptions.minHeight === 'string' && nextOptions.minHeight) {
        editorEl.style.minHeight = nextOptions.minHeight;
      }
      if (typeof nextOptions.maxHeight === 'string' && nextOptions.maxHeight) {
        editorEl.style.maxHeight = nextOptions.maxHeight;
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      detachObserver?.disconnect();
      detachObserver = null;
      unbindFormatBar();
      controller.destroy();
      const finalMd = getNativeValue();
      delete textareaEl.value;
      setNativeValue(finalMd);
      textareaEl.focus = origFocus;
      textareaEl.classList.remove('fc-source-hidden');
      if (textareaEl.dataset?.fcWasRequired === '1') {
        textareaEl.setAttribute('required', '');
        delete textareaEl.dataset.fcWasRequired;
      }
      wrapEl.remove();
      delete textareaEl._feishuComposer;
      delete textareaEl._feishuEditor;
    },
  };

  textareaEl._feishuComposer = api;
  textareaEl._feishuEditor = api;
  return api;
}
