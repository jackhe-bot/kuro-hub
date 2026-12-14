import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  normalizeTriggerText,
  matchBlockTrigger,
  matchInlineTrigger,
  markdownToComposerHtml,
  hasActiveStructuredBlock,
} from '../public/js/components/feishu-chat-composer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

// ============================================================================
// 1. Pure Trigger Matcher Unit Tests
// ============================================================================

test('matchBlockTrigger matches Feishu ordered/unordered/todo/quote/heading/codeblock triggers (Layer 1 & Layer 2 IME)', () => {
  // Ordered lists (Layer 1: without trailing space)
  assert.deepEqual(matchBlockTrigger('1.'), { kind: 'ol', start: 1 });
  assert.deepEqual(matchBlockTrigger('2.'), { kind: 'ol', start: 2 });
  assert.deepEqual(matchBlockTrigger('1、'), { kind: 'ol', start: 1 });
  assert.deepEqual(matchBlockTrigger('1。'), { kind: 'ol', start: 1 });
  assert.equal(matchBlockTrigger('0.'), null);
  assert.equal(matchBlockTrigger('第1、'), null);

  // Ordered lists (Layer 2: with trailing ASCII/NBSP/ideographic space)
  assert.deepEqual(matchBlockTrigger('1. ', { requireTrailingSpace: true }), { kind: 'ol', start: 1 });
  assert.deepEqual(matchBlockTrigger('1.\u00A0', { requireTrailingSpace: true }), { kind: 'ol', start: 1 });
  assert.deepEqual(matchBlockTrigger('1、 ', { requireTrailingSpace: true }), { kind: 'ol', start: 1 });
  assert.deepEqual(matchBlockTrigger('1。 ', { requireTrailingSpace: true }), { kind: 'ol', start: 1 });
  assert.deepEqual(matchBlockTrigger('1。\u3000', { requireTrailingSpace: true }), { kind: 'ol', start: 1 });
  assert.equal(matchBlockTrigger('1.', { requireTrailingSpace: true }), null);

  // Unordered lists
  assert.deepEqual(matchBlockTrigger('-'), { kind: 'ul' });
  assert.deepEqual(matchBlockTrigger('*'), { kind: 'ul' });
  assert.deepEqual(matchBlockTrigger('•'), { kind: 'ul' });
  assert.deepEqual(matchBlockTrigger('- ', { requireTrailingSpace: true }), { kind: 'ul' });

  // Checklist
  assert.deepEqual(matchBlockTrigger('[]'), { kind: 'todo', checked: false });
  assert.deepEqual(matchBlockTrigger('[ ]'), { kind: 'todo', checked: false });
  assert.deepEqual(matchBlockTrigger('[x]'), { kind: 'todo', checked: true });
  assert.deepEqual(matchBlockTrigger('[X] ', { requireTrailingSpace: true }), { kind: 'todo', checked: true });

  // Blockquote (ASCII & Chinese)
  assert.deepEqual(matchBlockTrigger('>'), { kind: 'blockquote' });
  assert.deepEqual(matchBlockTrigger('》'), { kind: 'blockquote' });
  assert.deepEqual(matchBlockTrigger('》 ', { requireTrailingSpace: true }), { kind: 'blockquote' });

  // Headings
  assert.deepEqual(matchBlockTrigger('#'), { kind: 'heading', level: 1 });
  assert.deepEqual(matchBlockTrigger('##'), { kind: 'heading', level: 2 });
  assert.deepEqual(matchBlockTrigger('###'), { kind: 'heading', level: 3 });
  assert.equal(matchBlockTrigger('####'), null);
  assert.deepEqual(matchBlockTrigger('## ', { requireTrailingSpace: true }), { kind: 'heading', level: 2 });

  // Code blocks
  assert.deepEqual(matchBlockTrigger('```'), { kind: 'codeblock', lang: '' });
  assert.deepEqual(matchBlockTrigger('```js'), { kind: 'codeblock', lang: 'js' });
  assert.deepEqual(matchBlockTrigger('```c++ ', { requireTrailingSpace: true }), { kind: 'codeblock', lang: 'c++' });

  // Zero-width space normalization
  assert.equal(normalizeTriggerText('\u200B1.\u00A0'), '1. ');
  assert.deepEqual(matchBlockTrigger('\u200B1.'), { kind: 'ol', start: 1 });
});

test('matchInlineTrigger matches bold, italic, strike, inline code and ignores invalid cases', () => {
  assert.deepEqual(matchInlineTrigger('hello **world**'), {
    kind: 'bold',
    tag: 'strong',
    content: 'world',
    matchLength: 9,
  });
  assert.deepEqual(matchInlineTrigger('hello **world** ', { requireTrailingSpace: true }), {
    kind: 'bold',
    tag: 'strong',
    content: 'world',
    matchLength: 10,
  });
  assert.deepEqual(matchInlineTrigger('run `npm test`'), {
    kind: 'code',
    tag: 'code',
    content: 'npm test',
    matchLength: 10,
  });
  assert.deepEqual(matchInlineTrigger('this is *italic*'), {
    kind: 'italic',
    tag: 'em',
    content: 'italic',
    matchLength: 8,
  });
  assert.deepEqual(matchInlineTrigger('~~removed~~'), {
    kind: 'strike',
    tag: 's',
    content: 'removed',
    matchLength: 11,
  });
  // Must not misfire on bold opening or triple backticks or cross-line
  assert.equal(matchInlineTrigger('**unclosed*'), null);
  assert.equal(matchInlineTrigger('```'), null);
  assert.equal(matchInlineTrigger('**a\nb**'), null);
});

test('markdownToComposerHtml produces Feishu-styled XSS-safe HTML with zero <img> tags', () => {
  const md = [
    '我要做一些饭，要做的饭如下：',
    '1. 红烧肉',
    '2. 西红柿炒蛋',
    '- [ ] 买葱姜蒜',
    '- [x] 洗米',
    '> 记得少放盐',
    '## 备忘',
    '使用 `npm test` 和 **重点** <script>alert(1)</script> ![x](https://evil.example/a.png)',
    '```js',
    'const x = 1;',
    '```',
  ].join('\n');

  const html = markdownToComposerHtml(md);
  assert.match(html, /<ol class="ac-md-ol"><li>红烧肉<\/li><li>西红柿炒蛋<\/li><\/ol>/);
  assert.match(html, /<ul class="ac-md-todo-list">/);
  assert.match(html, /data-checked="false"/);
  assert.match(html, /data-checked="true"/);
  assert.match(html, /<blockquote class="ac-md-quote">记得少放盐<\/blockquote>/);
  assert.match(html, /<h2 class="ac-md-h ac-md-h2">备忘<\/h2>/);
  assert.match(html, /<code class="ac-md-code">npm test<\/code>/);
  assert.match(html, /<strong>重点<\/strong>/);
  assert.match(html, /<pre class="ac-md-pre" data-lang="js"><code>const x = 1;<\/code><\/pre>/);
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /<img\b/i);
  assert.equal(hasActiveStructuredBlock(null), false);
});

// ============================================================================
// 2. Real Headless Chromium / Edge E2E DOM & Rendering Verification
// ============================================================================

function findHeadlessBrowserBinary() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

async function createLocalTestServer() {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/harness.html') {
      const html = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <style>
    :root {
      --accent: #2563EB;
      --accent-text: #1D4ED8;
      --bg-tonal: #F1F5F9;
      --text-primary: #0F172A;
      --text-secondary: #475569;
      --text-muted: #94A3B8;
      --border-strong: rgba(15, 23, 42, 0.14);
      --font-mono: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    /* Simulate ios-glass.css hostile rule that previously hid caret in code/pre */
    pre, code { caret-color: transparent !important; }
    body { margin: 20px; font-family: system-ui, sans-serif; font-size: 14px; }
    #composer { width: 520px; min-height: 84px; padding: 6px 4px; border: 1px solid #cbd5e1; }
  </style>
  <link rel="stylesheet" href="/styles/feishu-chat-composer.css" />
</head>
<body>
  <div id="composer" class="ac-rich-composer" contenteditable="true" data-placeholder="输入消息…"></div>
  <div id="fmtHost"></div>
  <div id="taHost" style="margin-top:16px;">
    <textarea id="taComposer" placeholder="抽屉输入…"></textarea>
  </div>
  <script type="module">
    import {
      attachFeishuChatComposer,
      mountFeishuChatComposerOnTextarea,
      serializeComposerDomToMarkdown,
      hasActiveStructuredBlock,
      renderFeishuFormatBarHtml,
      bindFeishuFormatBar,
      syncFeishuFormatBarState,
    } from '/js/components/feishu-chat-composer.js';

    window.__FCC = {
      attachFeishuChatComposer,
      mountFeishuChatComposerOnTextarea,
      serializeComposerDomToMarkdown,
      hasActiveStructuredBlock,
      renderFeishuFormatBarHtml,
      bindFeishuFormatBar,
      syncFeishuFormatBarState,
      ready: true,
    };
  </script>
</body>
</html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    const rel = urlPath.replace(/^\/+/, '');
    const full = path.resolve(ROOT, 'public', rel);
    if (!full.startsWith(path.resolve(ROOT, 'public')) || !fs.existsSync(full)) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(full);
    const mime =
      ext === '.js' || ext === '.mjs'
        ? 'application/javascript; charset=utf-8'
        : ext === '.css'
          ? 'text/css; charset=utf-8'
          : 'text/plain; charset=utf-8';
    res.writeHead(200, { 'Content-Type': mime });
    res.end(fs.readFileSync(full));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function runInHeadlessBrowser(url, fnSource) {
  const bin = findHeadlessBrowserBinary();
  assert.ok(bin, 'Expected Chrome or Edge binary for real browser verification');

  const debugPort = 9222 + Math.floor(Math.random() * 500);
  const tmpProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'fcc-cdp-'));
  const proc = spawn(
    bin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${tmpProfile}`,
      url,
    ],
    { stdio: 'ignore' }
  );

  try {
    let wsUrl = '';
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      try {
        const resp = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        if (resp.ok) {
          const pages = await resp.json();
          const page = pages.find((p) => p.type === 'page' && p.webSocketDebuggerUrl);
          if (page) {
            wsUrl = page.webSocketDebuggerUrl;
            break;
          }
        }
      } catch {
        // retry until browser starts
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(wsUrl, 'Failed to connect to headless browser CDP endpoint');

    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });

    let msgId = 0;
    const sendCdp = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++msgId;
        const onMsg = (ev) => {
          const data = JSON.parse(String(ev.data));
          if (data.id !== id) return;
          ws.removeEventListener('message', onMsg);
          if (data.error) reject(new Error(data.error.message || JSON.stringify(data.error)));
          else resolve(data.result);
        };
        ws.addEventListener('message', onMsg);
        ws.send(JSON.stringify({ id, method, params }));
      });

    // Wait for module script readiness
    const waitDeadline = Date.now() + 10000;
    while (Date.now() < waitDeadline) {
      const check = await sendCdp('Runtime.evaluate', {
        expression: 'Boolean(window.__FCC && window.__FCC.ready)',
        returnByValue: true,
      });
      if (check?.result?.value === true) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const evalRes = await sendCdp('Runtime.evaluate', {
      expression: `(${fnSource})()`,
      awaitPromise: true,
      returnByValue: true,
    });

    ws.close();

    if (evalRes.exceptionDetails) {
      throw new Error(
        `Browser exception: ${evalRes.exceptionDetails.exception?.description || evalRes.exceptionDetails.text}`
      );
    }
    return evalRes.result?.value;
  } finally {
    try {
      proc.kill();
    } catch {
      // ignore
    }
    await new Promise((r) => setTimeout(r, 250));
    try {
      fs.rmSync(tmpProfile, { recursive: true, force: true });
    } catch {
      // ignore locked temp cleanup on Windows
    }
  }
}

test('Real Chromium E2E: Feishu visual rendering, Chinese IME, multi-line lists, Backspace unwrap, checklist, codeblock & textarea adapter', async () => {
  const { server, baseUrl } = await createLocalTestServer();
  try {
    const result = await runInHeadlessBrowser(`${baseUrl}/harness.html`, async () => {
      const {
        attachFeishuChatComposer,
        mountFeishuChatComposerOnTextarea,
        serializeComposerDomToMarkdown,
        hasActiveStructuredBlock,
        renderFeishuFormatBarHtml,
        bindFeishuFormatBar,
        syncFeishuFormatBarState,
      } = window.__FCC;

      const composer = document.getElementById('composer');
      const fmtHost = document.getElementById('fmtHost');
      fmtHost.innerHTML = renderFeishuFormatBarHtml({ idPrefix: 'testFmt' });
      const fmtBar = fmtHost.firstElementChild;

      let sentCount = 0;
      let latestFormat = null;

      // Mirror agent-chat.js syncRichComposerState guard!
      const syncState = (el) => {
        const plain = String(el.textContent || '').replace(/\u00A0/g, ' ').trim();
        if (!hasActiveStructuredBlock(el) && !plain) {
          if (el.innerHTML !== '') el.innerHTML = '';
        }
      };

      const ctrl = attachFeishuChatComposer(composer, {
        onStateChange: syncState,
        onSend: () => {
          sentCount += 1;
        },
        onActiveFormatChange: (st) => {
          latestFormat = st;
          syncFeishuFormatBarState(fmtBar, st);
        },
      });
      bindFeishuFormatBar(fmtBar, ctrl);

      const fireKey = (el, key, extra = {}) => {
        const ev = new KeyboardEvent('keydown', {
          key,
          code: key === ' ' ? 'Space' : key,
          bubbles: true,
          cancelable: true,
          ...extra,
        });
        el.dispatchEvent(ev);
        return ev.defaultPrevented;
      };

      const setCaretEnd = (node, off) => {
        const r = document.createRange();
        r.setStart(node, off);
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      };

      const typeIntoCurrentCaret = (str) => {
        const sel = window.getSelection();
        const r = sel.getRangeAt(0);
        const tn = document.createTextNode(str);
        r.insertNode(tn);
        setCaretEnd(tn, tn.textContent.length);
        composer.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: str }));
        return tn;
      };

      // ── Scenario A: Empty composer -> "1." + Space -> unmistakable Feishu <ol> ──
      composer.focus();
      composer.innerHTML = '';
      const t1 = document.createTextNode('1.');
      composer.appendChild(t1);
      setCaretEnd(t1, 2);
      const preventedA = fireKey(composer, ' ');
      const olA = composer.querySelector('ol.ac-md-ol');
      const liA = olA?.querySelector('li');
      const olStyle = olA ? getComputedStyle(olA) : null;
      const scenarioA = {
        prevented: preventedA,
        hasOl: Boolean(olA),
        hasLi: Boolean(liA),
        olPaddingLeft: olStyle?.paddingLeft || '',
        olWhiteSpace: olStyle?.whiteSpace || '',
        liWhiteSpace: liA ? getComputedStyle(liA).whiteSpace : '',
        activeBlock: latestFormat?.block || '',
        activeLabel: latestFormat?.label || '',
        badgeVisible: !fmtBar.querySelector('.fc-fmt-badge').hidden,
        olBtnActive: fmtBar.querySelector('[data-fc-fmt="ol"]').classList.contains('is-active'),
        notWiped: composer.innerHTML.includes('<ol'),
      };

      // ── Scenario B: Backspace at offset 0 of empty <li> exits cleanly -> empty placeholder ──
      const preventedBsEmpty = fireKey(composer, 'Backspace');
      const scenarioB = {
        prevented: preventedBsEmpty,
        innerHTML: composer.innerHTML,
        activeBlock: latestFormat?.block || '',
      };

      // ── Scenario C: Multi-line dinner list (Line 1 preserved + Line 2 <ol> + Shift+Enter) ──
      composer.innerHTML = '';
      const line1 = document.createTextNode('我要做一些饭，要做的饭如下：');
      const br1 = document.createElement('br');
      const line2 = document.createTextNode('1.');
      composer.append(line1, br1, line2);
      setCaretEnd(line2, 2);
      fireKey(composer, ' ');
      typeIntoCurrentCaret('红烧肉');
      fireKey(composer, 'Enter', { shiftKey: true });
      typeIntoCurrentCaret('西红柿炒蛋');
      const scenarioC = {
        markdown: serializeComposerDomToMarkdown(composer),
        liCount: composer.querySelectorAll('ol.ac-md-ol > li').length,
        line1Preserved: composer.textContent.includes('我要做一些饭，要做的饭如下：'),
      };

      // ── Scenario D: Literal '\n' inside single pre-wrap text node ──
      composer.innerHTML = '';
      const nlNode = document.createTextNode('我要做一些饭：\n1.');
      composer.appendChild(nlNode);
      setCaretEnd(nlNode, nlNode.textContent.length);
      fireKey(composer, ' ');
      typeIntoCurrentCaret('清蒸鲈鱼');
      const scenarioD = {
        markdown: serializeComposerDomToMarkdown(composer),
        hasOl: Boolean(composer.querySelector('ol.ac-md-ol')),
      };

      // ── Scenario E: Chinese IME fragmented text nodes ("1" + "、" + " ") via compositionend/input ──
      composer.innerHTML = '';
      composer.dispatchEvent(new CompositionEvent('compositionstart'));
      const f1 = document.createTextNode('1');
      const f2 = document.createTextNode('、');
      const f3 = document.createTextNode(' ');
      composer.append(f1, f2, f3);
      // Chromium often leaves caret at element-offset (composer, 3) after compositionend!
      setCaretEnd(composer, 3);
      composer.dispatchEvent(new CompositionEvent('compositionend'));
      composer.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromComposition' }));
      typeIntoCurrentCaret('中文顿号有序列表');
      const scenarioE1 = {
        hasOl: Boolean(composer.querySelector('ol.ac-md-ol')),
        markdown: serializeComposerDomToMarkdown(composer),
      };

      // Also test "1。" + Space via IME input
      composer.innerHTML = '';
      const cnDot = document.createTextNode('1。 ');
      composer.appendChild(cnDot);
      setCaretEnd(cnDot, cnDot.textContent.length);
      composer.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: ' ' }));
      typeIntoCurrentCaret('中文句号有序列表');
      const scenarioE2 = {
        hasOl: Boolean(composer.querySelector('ol.ac-md-ol')),
        markdown: serializeComposerDomToMarkdown(composer),
      };

      // ── Scenario F: Backspace at offset 0 of NON-empty <li> preserves text! ──
      const liNonEmpty = composer.querySelector('ol > li');
      setCaretEnd(liNonEmpty.firstChild, 0);
      fireKey(composer, 'Backspace');
      const scenarioF = {
        hasOlAfterBs: Boolean(composer.querySelector('ol')),
        markdown: serializeComposerDomToMarkdown(composer),
      };

      // ── Scenario G: All other Feishu blocks & inline formats + caret-color fix ──
      // Unordered list
      composer.innerHTML = '';
      const ulT = document.createTextNode('-');
      composer.appendChild(ulT);
      setCaretEnd(ulT, 1);
      fireKey(composer, ' ');
      typeIntoCurrentCaret('无序项');
      const ulMd = serializeComposerDomToMarkdown(composer);

      // Blockquote (Chinese 》)
      composer.innerHTML = '';
      const bqT = document.createTextNode('》');
      composer.appendChild(bqT);
      setCaretEnd(bqT, 1);
      fireKey(composer, ' ');
      typeIntoCurrentCaret('飞书引用块');
      const bqMd = serializeComposerDomToMarkdown(composer);

      // Heading ##
      composer.innerHTML = '';
      const h2T = document.createTextNode('##');
      composer.appendChild(h2T);
      setCaretEnd(h2T, 2);
      fireKey(composer, ' ');
      typeIntoCurrentCaret('小标题');
      const h2Md = serializeComposerDomToMarkdown(composer);

      // Inline code & bold & caret-color verification
      composer.innerHTML = '';
      const codeT = document.createTextNode('运行 `npm test`');
      composer.appendChild(codeT);
      setCaretEnd(codeT, codeT.textContent.length);
      fireKey(composer, ' ');
      typeIntoCurrentCaret('和 **重点**');
      fireKey(composer, ' ');
      const codeEl = composer.querySelector('code.ac-md-code');
      const codeCaretColor = codeEl ? getComputedStyle(codeEl).caretColor : '';
      const inlineMd = serializeComposerDomToMarkdown(composer);

      // Fenced code block ```js + Space + Shift+Enter raw newline
      composer.innerHTML = '';
      const preT = document.createTextNode('```js');
      composer.appendChild(preT);
      setCaretEnd(preT, 5);
      fireKey(composer, ' ');
      typeIntoCurrentCaret('const a = 1;');
      fireKey(composer, 'Enter', { shiftKey: true });
      typeIntoCurrentCaret('const b = 2;');
      const preMd = serializeComposerDomToMarkdown(composer);

      // Checklist [] + Space + toggle checkbox click
      composer.innerHTML = '';
      const todoT = document.createTextNode('[]');
      composer.appendChild(todoT);
      setCaretEnd(todoT, 2);
      fireKey(composer, ' ');
      typeIntoCurrentCaret('完成单测');
      const todoUncheckedMd = serializeComposerDomToMarkdown(composer);
      composer.querySelector('.ac-md-todo-box').click();
      const todoCheckedMd = serializeComposerDomToMarkdown(composer);

      // Enter sends
      const beforeSend = sentCount;
      fireKey(composer, 'Enter');

      // ── Scenario H: Drop-in Textarea Adapter (`mountFeishuChatComposerOnTextarea`) ──
      const ta = document.getElementById('taComposer');
      let taSentMd = '';
      const taApi = mountFeishuChatComposerOnTextarea(ta, {
        variant: 'drawer',
        enterToSend: true,
        onSend: (md) => {
          taSentMd = md;
        },
      });
      taApi.focus();
      const taN = document.createTextNode('1.');
      taApi.editorEl.appendChild(taN);
      setCaretEnd(taN, 2);
      fireKey(taApi.editorEl, ' ');
      const taSel = window.getSelection();
      const taR = taSel.getRangeAt(0);
      const taTxt = document.createTextNode('抽屉列表项');
      taR.insertNode(taTxt);
      setCaretEnd(taTxt, taTxt.textContent.length);
      taApi.editorEl.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }));
      const taSyncedVal = ta.value;
      fireKey(taApi.editorEl, 'Enter');
      // Programmatic clear via ta.value = ''
      ta.value = '';
      const taClearedHtml = taApi.editorEl.innerHTML;

      // ── Scenario I: Atomic @mention chip preserved in serializer ──
      composer.innerHTML =
        '<span class="ac-inline-chip is-mention" contenteditable="false" data-mention-role="dev" data-mention-name="开发">@开发</span> 请看下<ol class="ac-md-ol"><li>问题A</li></ol>';
      const chipMd = serializeComposerDomToMarkdown(composer, {
        onChip: (el) => {
          if (el.classList.contains('ac-inline-chip')) {
            return `@${el.getAttribute('data-mention-name')}`;
          }
          return null;
        },
      });

      ctrl.destroy();
      taApi.destroy();

      return {
        scenarioA,
        scenarioB,
        scenarioC,
        scenarioD,
        scenarioE1,
        scenarioE2,
        scenarioF,
        scenarioG: {
          ulMd,
          bqMd,
          h2Md,
          inlineMd,
          codeCaretColor,
          preMd,
          todoUncheckedMd,
          todoCheckedMd,
          sentTriggered: sentCount === beforeSend + 1,
        },
        scenarioH: {
          taSyncedVal,
          taSentMd,
          taClearedHtml,
        },
        scenarioI: { chipMd },
      };
    });

    // Assert Scenario A: 1. + Space renders unmistakable indented Feishu <ol>
    assert.equal(result.scenarioA.prevented, true);
    assert.equal(result.scenarioA.hasOl, true);
    assert.equal(result.scenarioA.hasLi, true);
    assert.equal(result.scenarioA.olPaddingLeft, '28px');
    assert.equal(result.scenarioA.olWhiteSpace, 'normal');
    assert.equal(result.scenarioA.liWhiteSpace, 'pre-wrap');
    assert.equal(result.scenarioA.activeBlock, 'ol');
    assert.equal(result.scenarioA.activeLabel, '有序列表');
    assert.equal(result.scenarioA.badgeVisible, true);
    assert.equal(result.scenarioA.olBtnActive, true);
    assert.equal(result.scenarioA.notWiped, true);

    // Assert Scenario B: Backspace at offset 0 of empty <li> exits cleanly
    assert.equal(result.scenarioB.prevented, true);
    assert.equal(result.scenarioB.innerHTML, '');
    assert.equal(result.scenarioB.activeBlock, '');

    // Assert Scenario C: Multi-line dinner scenario
    assert.equal(result.scenarioC.line1Preserved, true);
    assert.equal(result.scenarioC.liCount, 2);
    assert.equal(
      result.scenarioC.markdown,
      '我要做一些饭，要做的饭如下：\n1. 红烧肉\n2. 西红柿炒蛋'
    );

    // Assert Scenario D: Literal '\n' inside single pre-wrap text node
    assert.equal(result.scenarioD.hasOl, true);
    assert.equal(result.scenarioD.markdown, '我要做一些饭：\n1. 清蒸鲈鱼');

    // Assert Scenario E: Chinese IME fragmented text nodes & Chinese punctuation
    assert.equal(result.scenarioE1.hasOl, true);
    assert.equal(result.scenarioE1.markdown, '1. 中文顿号有序列表');
    assert.equal(result.scenarioE2.hasOl, true);
    assert.equal(result.scenarioE2.markdown, '1. 中文句号有序列表');

    // Assert Scenario F: Backspace at offset 0 of non-empty <li> unwraps & preserves text
    assert.equal(result.scenarioF.hasOlAfterBs, false);
    assert.equal(result.scenarioF.markdown, '中文句号有序列表');

    // Assert Scenario G: ul / quote / h2 / inline code & bold / caret-color / pre / checklist / send
    assert.equal(result.scenarioG.ulMd, '- 无序项');
    assert.equal(result.scenarioG.bqMd, '> 飞书引用块');
    assert.equal(result.scenarioG.h2Md, '## 小标题');
    assert.equal(result.scenarioG.inlineMd, '运行 `npm test` 和 **重点**');
    assert.notEqual(result.scenarioG.codeCaretColor, 'rgba(0, 0, 0, 0)');
    assert.equal(result.scenarioG.preMd, '```js\nconst a = 1;\nconst b = 2;\n```');
    assert.equal(result.scenarioG.todoUncheckedMd, '- [ ] 完成单测');
    assert.equal(result.scenarioG.todoCheckedMd, '- [x] 完成单测');
    assert.equal(result.scenarioG.sentTriggered, true);

    // Assert Scenario H: Drop-in Textarea Adapter
    assert.equal(result.scenarioH.taSyncedVal, '1. 抽屉列表项');
    assert.equal(result.scenarioH.taSentMd, '1. 抽屉列表项');
    assert.equal(result.scenarioH.taClearedHtml, '');

    // Assert Scenario I: Atomic chip preserved
    assert.equal(result.scenarioI.chipMd, '@开发 请看下\n1. 问题A');
  } finally {
    server.close();
  }
});

test('Unified rollout wiring: index.html, agent-chat.js, app.js, inbox.js, and feishu-md-editor.js all use feishu-chat-composer', () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const agentChatJs = fs.readFileSync(path.join(ROOT, 'public/js/views/agent-chat.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const inboxJs = fs.readFileSync(path.join(ROOT, 'public/js/views/inbox.js'), 'utf8');
  const feishuMdJs = fs.readFileSync(path.join(ROOT, 'public/js/feishu-md-editor.js'), 'utf8');

  assert.match(indexHtml, /\/styles\/feishu-chat-composer\.css/);
  assert.match(agentChatJs, /from '\.\.\/components\/feishu-chat-composer\.js/);
  assert.match(agentChatJs, /attachFeishuChatComposer\(composer,/);
  assert.match(agentChatJs, /mountFeishuChatComposerOnTextarea\(inp,/);
  assert.match(agentChatJs, /hasActiveStructuredBlock\(el\)/);

  assert.match(appJs, /from '\.\/components\/feishu-chat-composer\.js/);
  assert.match(appJs, /mountFeishuChatComposerOnTextarea\(initialAdInput,/);
  assert.match(appJs, /id="adInput"[^>]*data-no-feishu-md|data-no-feishu-md[^>]*id="adInput"/);

  assert.match(inboxJs, /from '\.\.\/components\/feishu-chat-composer\.js/);
  assert.match(inboxJs, /mountFeishuChatComposerOnTextarea\(nextEl,/);

  assert.match(feishuMdJs, /from '\.\/components\/feishu-chat-composer\.js/);
  assert.match(feishuMdJs, /mountFeishuChatComposerOnTextarea/);
  assert.match(feishuMdJs, /acMcpModalArgs/);
  assert.match(feishuMdJs, /acVaultFieldValue/);
});

