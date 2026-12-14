import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildHtmlCspWithImportMap,
  buildImportMapJson,
  computeImportMapCspHash,
  rewriteHtmlAssetVersions,
} from '../core/server/asset-manifest.mjs';
import { HTML_CSP, serveStaticFile } from '../server/http-utils.mjs';
import { mountFeishuChatComposerOnTextarea } from '../public/js/components/feishu-chat-composer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function walkJsFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkJsFiles(full, out);
    } else if (entry.isFile() && (entry.name.endsWith('.js') || entry.name.endsWith('.mjs'))) {
      out.push(full);
    }
  }
  return out;
}

describe('ESM Importmap injection & clean relative JS imports', () => {
  test('rewriteHtmlAssetVersions injects valid <script type="importmap"> inside <head> before <script type="module">', () => {
    const manifest = {
      generatedAt: '2026-12-14T17:00:00.000Z',
      totalFiles: 5,
      assets: {
        '/js/app.js': 'aaaa1111',
        '/js/state.js': 'bbbb2222',
        '/js/views/agent-chat.js': 'cccc3333',
        '/vendor/kuro-md-editor.mjs': 'dddd4444',
        '/styles/agent-chat.css': 'eeee5555',
      },
    };

    // Case 1: <script type="module"> in <body> (matches public/index.html)
    const indexHtml = [
      '<!DOCTYPE html>',
      '<html>',
      '<head>',
      '  <meta charset="UTF-8">',
      '  <link rel="stylesheet" href="/styles/agent-chat.css?v=old">',
      '</head>',
      '<body>',
      '  <script type="module" src="/js/app.js?v=old"></script>',
      '</body>',
      '</html>',
    ].join('\n');

    const rewritten = rewriteHtmlAssetVersions(indexHtml, manifest);
    const importMapMatch = rewritten.match(/<script type="importmap">([\s\S]*?)<\/script>/i);
    assert.ok(importMapMatch, 'Expected <script type="importmap"> to be injected');

    const headCloseIdx = rewritten.indexOf('</head>');
    const importMapIdx = rewritten.indexOf('<script type="importmap">');
    const moduleScriptIdx = rewritten.indexOf('<script type="module"');
    assert.ok(importMapIdx > 0 && importMapIdx < headCloseIdx, 'importmap must be inside <head>');
    assert.ok(importMapIdx < moduleScriptIdx, 'importmap must precede <script type="module">');

    const parsed = JSON.parse(importMapMatch[1]);
    assert.deepEqual(parsed, {
      imports: {
        '/js/app.js': '/js/app.js?v=aaaa1111',
        '/js/state.js': '/js/state.js?v=bbbb2222',
        '/js/views/agent-chat.js': '/js/views/agent-chat.js?v=cccc3333',
        '/vendor/kuro-md-editor.mjs': '/vendor/kuro-md-editor.mjs?v=dddd4444',
      },
    });
    assert.equal(parsed.imports['/styles/agent-chat.css'], undefined, 'CSS files must not appear in importmap');

    // Existing HTML asset rewriting & window.__KURO_ASSET_MANIFEST__ script preserved
    assert.ok(rewritten.includes('href="/styles/agent-chat.css?v=eeee5555"'));
    assert.ok(rewritten.includes('src="/js/app.js?v=aaaa1111"'));
    assert.ok(rewritten.includes('/js/asset-manifest.js?v='));

    // Case 2: <script type="module"> inside <head> — importmap must STILL precede it
    const headModuleHtml = [
      '<!DOCTYPE html>',
      '<html><head>',
      '  <script type="module" src="/js/app.js?v=old"></script>',
      '</head><body></body></html>',
    ].join('\n');
    const rewrittenHeadMod = rewriteHtmlAssetVersions(headModuleHtml, manifest);
    assert.ok(
      rewrittenHeadMod.indexOf('<script type="importmap">') <
        rewrittenHeadMod.indexOf('<script type="module"'),
      'importmap must be injected before <script type="module"> even when module script is in <head>'
    );

    // Case 3: Existing importmap is not duplicated
    const alreadyHasMap = rewriteHtmlAssetVersions(rewritten, manifest);
    assert.equal(
      (alreadyHasMap.match(/<script type="importmap">/gi) || []).length,
      1,
      'Must not inject duplicate importmap tags'
    );

    // Case 4: CSP hash helper matches exact importmap payload without unsafe-inline
    const importMapJson = buildImportMapJson(manifest);
    const expectedHash = `'sha256-${crypto.createHash('sha256').update(importMapJson, 'utf8').digest('base64')}'`;
    assert.equal(computeImportMapCspHash(manifest), expectedHash);
    const csp = buildHtmlCspWithImportMap(HTML_CSP, manifest);
    assert.ok(csp.includes(`script-src 'self' ${expectedHash}`));
    assert.ok(!/script-src[^;]*unsafe-inline/i.test(csp));
  });

  test('public/js/ (excluding agent-chat.js) has zero stale ?v= on relative JS/MJS imports', () => {
    const publicJsDir = path.join(REPO_ROOT, 'public', 'js');
    const excluded = path.resolve(publicJsDir, 'views', 'agent-chat.js');
    const files = walkJsFiles(publicJsDir).filter((f) => path.resolve(f) !== excluded);

    const staticImportRe = /\b(?:import|export)\b[^;\n]*?\bfrom\s*['"](\.\.?\/[^'"]+\.(?:js|mjs)\?v=[^'"]+)['"]/g;
    const dynamicImportRe = /\bimport\s*\(\s*['"](\.\.?\/[^'"]+\.(?:js|mjs)\?v=[^'"]+)['"]\s*\)/g;
    const specEntryRe = /['"](\.\.?\/views\/[^'"]+\.(?:js|mjs)\?v=[^'"]+)['"]/g;

    const offenders = [];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      for (const re of [staticImportRe, dynamicImportRe, specEntryRe]) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(src)) !== null) {
          offenders.push(`${path.relative(REPO_ROOT, file)}: ${m[1]}`);
        }
      }
    }

    assert.deepEqual(offenders, [], `Found stale ?v= on relative JS imports:\n${offenders.join('\n')}`);
  });
});

describe('HTTP static file ETag / Last-Modified + 304 Not Modified', () => {
  test('serveStaticFile emits ETag & Last-Modified and returns 304 with empty body on matching If-None-Match / If-Modified-Since', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kuro-etag-test-'));
    const jsPath = path.join(tmpDir, 'sample.js');
    const content = 'export const answer = 42;\n';
    fs.writeFileSync(jsPath, content, 'utf8');
    const stat = fs.statSync(jsPath);
    const expectedEtag = `W/"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;

    const server = http.createServer((req, res) => {
      const pathname = (req.url || '/').split('?')[0];
      if (!serveStaticFile(res, tmpDir, pathname)) {
        res.writeHead(404);
        res.end('Not Found');
      }
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Initial GET -> 200 with ETag, Last-Modified, Cache-Control, and full body
      const res1 = await fetch(`${baseUrl}/sample.js`);
      assert.equal(res1.status, 200);
      assert.equal(res1.headers.get('etag'), expectedEtag);
      assert.equal(res1.headers.get('last-modified'), stat.mtime.toUTCString());
      assert.equal(res1.headers.get('cache-control'), 'no-cache');
      assert.equal(res1.headers.get('content-type'), 'application/javascript; charset=utf-8');
      assert.equal(await res1.text(), content);

      // 2. Conditional GET with matching If-None-Match -> 304 with empty body
      const res304 = await fetch(`${baseUrl}/sample.js`, {
        headers: { 'If-None-Match': expectedEtag },
      });
      assert.equal(res304.status, 304);
      assert.equal(res304.headers.get('etag'), expectedEtag);
      assert.equal(res304.headers.get('last-modified'), stat.mtime.toUTCString());
      assert.equal(res304.headers.get('cache-control'), 'no-cache');
      assert.equal(await res304.text(), '');

      // 3. Conditional GET with mismatched If-None-Match -> 200 with full body
      const resMiss = await fetch(`${baseUrl}/sample.js`, {
        headers: { 'If-None-Match': 'W/"0-0"' },
      });
      assert.equal(resMiss.status, 200);
      assert.equal(await resMiss.text(), content);

      // 4. Conditional GET with matching If-Modified-Since (no If-None-Match) -> 304
      const resIms = await fetch(`${baseUrl}/sample.js`, {
        headers: { 'If-Modified-Since': stat.mtime.toUTCString() },
      });
      assert.equal(resIms.status, 304);
      assert.equal(await resIms.text(), '');

      // 5. HEAD request -> 200 with headers and empty body
      const resHead = await fetch(`${baseUrl}/sample.js`, { method: 'HEAD' });
      assert.equal(resHead.status, 200);
      assert.equal(resHead.headers.get('etag'), expectedEtag);
      assert.equal(await resHead.text(), '');
    } finally {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('feishu-chat-composer hidden textarea required stripping & callback update', () => {
  function createMockDom() {
    class MockClassList {
      constructor() {
        this._set = new Set();
      }
      add(...cls) {
        for (const c of cls) if (c) this._set.add(c);
      }
      remove(...cls) {
        for (const c of cls) this._set.delete(c);
      }
      toggle(c, force) {
        if (force === undefined) {
          if (this._set.has(c)) this._set.delete(c);
          else this._set.add(c);
          return this._set.has(c);
        }
        if (force) this._set.add(c);
        else this._set.delete(c);
        return Boolean(force);
      }
      contains(c) {
        return this._set.has(c);
      }
    }

    class MockElement {
      constructor(tagName, ownerDocument) {
        this.tagName = tagName.toUpperCase();
        this.ownerDocument = ownerDocument;
        this.attrs = new Map();
        this.dataset = {};
        this.style = {};
        this.classList = new MockClassList();
        this.children = [];
        this.parentNode = null;
        this.isConnected = true;
        this.listeners = new Map();
        this._innerHTML = '';
        this.textContent = '';
      }
      get className() {
        return [...this.classList._set].join(' ');
      }
      set className(val) {
        this.classList._set = new Set(String(val || '').split(/\s+/).filter(Boolean));
      }
      get innerHTML() {
        return this._innerHTML;
      }
      set innerHTML(val) {
        this._innerHTML = String(val ?? '');
        this.textContent = this._innerHTML.replace(/<[^>]+>/g, '');
      }
      get nextSibling() {
        if (!this.parentNode) return null;
        const idx = this.parentNode.children.indexOf(this);
        return idx >= 0 ? this.parentNode.children[idx + 1] || null : null;
      }
      get childNodes() {
        return this.children;
      }
      hasAttribute(name) {
        return this.attrs.has(name);
      }
      getAttribute(name) {
        return this.attrs.has(name) ? this.attrs.get(name) : null;
      }
      setAttribute(name, val) {
        this.attrs.set(name, String(val ?? ''));
      }
      removeAttribute(name) {
        this.attrs.delete(name);
      }
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      }
      insertBefore(child, ref) {
        child.parentNode = this;
        const idx = ref ? this.children.indexOf(ref) : -1;
        if (idx >= 0) this.children.splice(idx, 0, child);
        else this.children.push(child);
        return child;
      }
      remove() {
        if (!this.parentNode) return;
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
        this.isConnected = false;
      }
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(fn);
      }
      removeEventListener(type, fn) {
        this.listeners.get(type)?.delete(fn);
      }
      dispatchEvent() {
        return true;
      }
      focus() {}
      querySelector() {
        return null;
      }
      querySelectorAll() {
        return [];
      }
    }

    class MockTextAreaElement extends MockElement {
      constructor(ownerDocument) {
        super('TEXTAREA', ownerDocument);
        this._val = '';
        this.disabled = false;
        this.readOnly = false;
      }
      get value() {
        return this._val;
      }
      set value(v) {
        this._val = String(v ?? '');
      }
    }

    const doc = {
      defaultView: null,
      body: null,
      createElement(tag) {
        return String(tag).toLowerCase() === 'textarea'
          ? new MockTextAreaElement(doc)
          : new MockElement(tag, doc);
      },
      addEventListener() {},
      removeEventListener() {},
    };
    const win = {
      HTMLTextAreaElement: MockTextAreaElement,
      getSelection: () => null,
      addEventListener() {},
      removeEventListener() {},
    };
    doc.defaultView = win;
    doc.body = new MockElement('BODY', doc);
    return { doc, win, MockTextAreaElement };
  }

  test('strips required attribute on mount, updates callbacks on re-mount, and restores required on destroy', () => {
    const { doc } = createMockDom();
    const form = doc.createElement('form');
    doc.body.appendChild(form);

    const textarea = doc.createElement('textarea');
    textarea.id = 'acSchedGoal';
    textarea.setAttribute('required', '');
    form.appendChild(textarea);

    const calls1 = [];
    const calls2 = [];

    const inst1 = mountFeishuChatComposerOnTextarea(textarea, {
      onChange: (md) => calls1.push(md),
    });
    assert.ok(inst1, 'Expected composer instance');
    assert.equal(textarea.hasAttribute('required'), false, 'Hidden textarea must not keep required attribute');
    assert.equal(textarea.dataset.fcWasRequired, '1');
    assert.equal(textarea.classList.contains('fc-source-hidden'), true);

    // Re-mounting with updated callback must reuse the instance and update callbacks
    const inst2 = mountFeishuChatComposerOnTextarea(textarea, {
      onChange: (md) => calls2.push(md),
    });
    assert.equal(inst2, inst1);
    inst2.setMarkdown('Updated schedule prompt');
    assert.deepEqual(calls1, [], 'Old onChange callback must be replaced on re-mount');
    assert.deepEqual(calls2, ['Updated schedule prompt'], 'New onChange callback must fire');

    // Destroy must restore required attribute cleanly
    inst1.destroy();
    assert.equal(textarea.hasAttribute('required'), true, 'destroy() must restore required attribute');
    assert.equal(textarea.dataset.fcWasRequired, undefined);
    assert.equal(textarea.classList.contains('fc-source-hidden'), false);

    // Non-required textarea should stay non-required after mount + destroy
    const optTa = doc.createElement('textarea');
    form.appendChild(optTa);
    const optInst = mountFeishuChatComposerOnTextarea(optTa, {});
    assert.equal(optTa.hasAttribute('required'), false);
    assert.equal(optTa.dataset.fcWasRequired, undefined);
    optInst.destroy();
    assert.equal(optTa.hasAttribute('required'), false);
  });
});
