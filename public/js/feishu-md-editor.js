/**
 * Feishu-style WYSIWYG Markdown Rich Input Editor (Unified Adapter)
 *
 * Delegates all core Markdown parsing, dual-layer IME input rules, list/quote/
 * heading/codeblock/checklist editing, and DOM <-> Markdown serialization to the
 * unified `public/js/components/feishu-chat-composer.js` engine so every chat and
 * multi-line Markdown input across Kuro Hub shares one consistent Feishu experience.
 *
 * Preserves 100% of the exported API (`markdownToEditorHtml`, `editorDomToMarkdown`,
 * `mountFeishuMdEditor`, `initGlobalFeishuMdAutoEnhance`) and keeps plain code/JSON/
 * secret/rule `<textarea>` elements (`.mono`, `spellcheck="false"`, `data-no-feishu-md`,
 * `#acMcpModalArgs`, `#acVaultFieldValue`) untouched.
 */

import {
  markdownToComposerHtml,
  serializeComposerDomToMarkdown,
  mountFeishuChatComposerOnTextarea,
} from './components/feishu-chat-composer.js';

export function markdownToEditorHtml(md) {
  return markdownToComposerHtml(md);
}

export function editorDomToMarkdown(rootEl) {
  return serializeComposerDomToMarkdown(rootEl);
}

/**
 * Mount the unified Feishu Markdown editor transparently bound to a `<textarea>`.
 */
export function mountFeishuMdEditor(textareaEl, options = {}) {
  if (!textareaEl || textareaEl.tagName !== 'TEXTAREA') return null;
  if (textareaEl._feishuComposer) {
    textareaEl._feishuComposer.updateOptions?.(options);
    return textareaEl._feishuComposer;
  }

  const {
    placeholder = textareaEl.getAttribute('placeholder') || '',
    showToolbar = false,
    enterToSend = false,
    variant = 'default',
    minHeight = '',
    maxHeight = '',
    onChange,
    onSend,
    onSubmit,
    onEscape,
    onCtrlEnter,
    onPasteFiles,
  } = options;

  return mountFeishuChatComposerOnTextarea(textareaEl, {
    placeholder,
    showFormatBar: Boolean(showToolbar),
    enterToSend: Boolean(enterToSend),
    variant,
    minHeight,
    maxHeight,
    onChange,
    onSend: typeof onSend === 'function' ? onSend : onSubmit,
    onEscape,
    onCtrlEnter,
    onPasteFiles,
  });
}

let globalAutoEnhanceAttached = false;

function shouldSkipTextarea(el) {
  if (!el || el.tagName !== 'TEXTAREA') return true;
  if (el._feishuComposer || el._feishuEditor) return true;
  if (el.classList.contains('mono')) return true;
  if (el.getAttribute('spellcheck') === 'false') return true;
  if (el.hasAttribute('data-no-feishu-md')) return true;
  if (el.classList.contains('fc-source-hidden') || el.classList.contains('fmd-source-hidden')) {
    return true;
  }
  if (el.disabled || el.readOnly) return true;
  if (el.id === 'acMcpModalArgs' || el.id === 'acVaultFieldValue') return true;
  if (el.closest('.fc-ta-wrap, .fmd-wrap, .ProseMirror, .kre-root, .kuro-rich-editor')) {
    return true;
  }
  return false;
}

function autoMountTextarea(el) {
  if (shouldSkipTextarea(el)) return;

  const placeholderText = String(el.getAttribute('placeholder') || '');
  const isChatComposer =
    el.classList.contains('ac-composer-input') ||
    el.id === 'acComposerInput' ||
    /Enter\s*发送/i.test(placeholderText) ||
    Boolean(el.closest('.ac-composer, .ac-rs-sub-composer, .ac-btw-composer, .ac-btw-foot, [class*="btw"]'));

  if (isChatComposer) {
    const isEmbeddedBox = Boolean(el.closest('.ac-composer'));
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
  const rows = Number.isFinite(rowsAttr) && rowsAttr > 0 ? rowsAttr : el.rows || 2;

  if (rows >= 4) {
    mountFeishuMdEditor(el, {
      showToolbar: false,
      variant: 'default',
      minHeight: '140px',
      maxHeight: '48vh',
    });
  } else {
    mountFeishuMdEditor(el, {
      showToolbar: false,
      variant: 'compact',
      minHeight: '88px',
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
  for (let i = 0; i < textareas.length; i += 1) {
    autoMountTextarea(textareas[i]);
  }
}

/**
 * Idempotently scan & auto-enhance all eligible `<textarea>` elements on the page,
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
        for (let i = 0; i < mutations.length; i += 1) {
          const added = mutations[i].addedNodes;
          for (let j = 0; j < added.length; j += 1) {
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
