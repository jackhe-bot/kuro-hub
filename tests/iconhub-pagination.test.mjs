import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  ICONHUB_PAGE_SIZES,
  DEFAULT_ICONHUB_PAGE_SIZE,
  computeIconPageInfo,
  buildVisiblePageNumbers,
  renderIconPaginationHtml,
} from '../public/js/views/iconhub.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const VIEW_JS = path.join(REPO_ROOT, 'public/js/views/iconhub.js');
const BRIDGE_JS = path.join(REPO_ROOT, 'public/js/iconhub-embed-bridge.js');
const EMBED_CSS = path.join(REPO_ROOT, 'public/styles/iconhub-embed-theme.css');
const WORKBENCH_CSS = path.join(REPO_ROOT, 'public/styles/iconhub-workbench.css');

function stripCssCommentsAndStrings(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '/' && css[i + 1] === '*') {
      i += 2;
      while (i < css.length && !(css[i] === '*' && css[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (css[i] === '"' || css[i] === "'") {
      const q = css[i++];
      while (i < css.length && css[i] !== q) {
        if (css[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }
    out += css[i++];
  }
  return out;
}

function assertBalancedCssBraces(cssPath) {
  const raw = fs.readFileSync(cssPath, 'utf8');
  const clean = stripCssCommentsAndStrings(raw);
  let depth = 0;
  for (let i = 0; i < clean.length; i++) {
    if (clean[i] === '{') depth++;
    else if (clean[i] === '}') {
      depth--;
      assert.ok(depth >= 0, `${path.basename(cssPath)} 出现多余的右花括号 '}'`);
    }
  }
  assert.equal(depth, 0, `${path.basename(cssPath)} 花括号未闭合，剩余深度 ${depth}`);
  return raw;
}

/* ============================================================================
 * 1. Syntax checks via `node --check`
 * ============================================================================ */
test('syntax: public/js/views/iconhub.js 与 public/js/iconhub-embed-bridge.js 无语法错误', () => {
  assert.doesNotThrow(() => {
    execFileSync(process.execPath, ['--check', VIEW_JS], { stdio: 'pipe' });
  });
  assert.doesNotThrow(() => {
    execFileSync(process.execPath, ['--check', BRIDGE_JS], { stdio: 'pipe' });
  });
});

/* ============================================================================
 * 2. Builtin Workbench Pagination (public/js/views/iconhub.js)
 * ============================================================================ */
test('builtin workbench: 分页计算、钳制、省略号与 HTML 渲染逻辑正确', () => {
  assert.deepEqual(ICONHUB_PAGE_SIZES, [24, 48, 72, 96]);
  assert.equal(DEFAULT_ICONHUB_PAGE_SIZE, 48);

  // Empty list
  const empty = computeIconPageInfo(0, 3, 48);
  assert.deepEqual(empty, { total: 0, page: 1, size: 48, pages: 1, offset: 0, from: 0, to: 0 });
  assert.equal(renderIconPaginationHtml(empty), '');

  // Invalid pageSize falls back to 48
  const fallbackSize = computeIconPageInfo(100, 2, 17);
  assert.equal(fallbackSize.size, 48);
  assert.equal(fallbackSize.pages, 3);
  assert.equal(fallbackSize.page, 2);
  assert.equal(fallbackSize.offset, 48);
  assert.equal(fallbackSize.from, 49);
  assert.equal(fallbackSize.to, 96);

  // Clamping when page exceeds total pages (e.g., after delete)
  const clamped = computeIconPageInfo(60, 5, 48);
  assert.equal(clamped.pages, 2);
  assert.equal(clamped.page, 2);
  assert.equal(clamped.from, 49);
  assert.equal(clamped.to, 60);

  // Visible page numbers with ellipsis
  assert.deepEqual(buildVisiblePageNumbers(1, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(buildVisiblePageNumbers(1, 12), [1, 2, '…', 12]);
  assert.deepEqual(buildVisiblePageNumbers(6, 12), [1, '…', 5, 6, 7, '…', 12]);
  assert.deepEqual(buildVisiblePageNumbers(12, 12), [1, '…', 11, 12]);

  // Single page still renders compact summary + page size switcher
  const singlePage = computeIconPageInfo(30, 1, 48);
  const singleHtml = renderIconPaginationHtml(singlePage);
  assert.match(singleHtml, /共 <strong class="mono">30<\/strong> 个图标/);
  assert.match(singleHtml, /data-ih-page-size="24"/);
  assert.match(singleHtml, /data-ih-page-size="48"/);
  assert.match(singleHtml, /data-ih-page-size="72"/);
  assert.match(singleHtml, /data-ih-page-size="96"/);
  assert.doesNotMatch(singleHtml, /id="ihPageJumpForm"/);

  // Multi page renders navigation + jump form
  const multiHtml = renderIconPaginationHtml(fallbackSize);
  assert.match(multiHtml, /data-ih-page="1"/);
  assert.match(multiHtml, /data-ih-page="3"/);
  assert.match(multiHtml, /id="ihPageJumpForm"/);
});

test('builtin workbench: 静态结构校验包含 #ihPaginationHost、pageSize 持久化、筛选重置与跨页导航', () => {
  const src = fs.readFileSync(VIEW_JS, 'utf8');
  assert.match(src, /id="ihPaginationHost"/);
  assert.match(src, /homenet\.iconhub\.pageSize/);
  assert.match(src, /renderPaginationBar\(/);
  assert.match(src, /scrollGridToTop\(/);
  assert.match(src, /list\.slice\(pageState\.offset,\s*pageState\.offset \+ pageState\.size\)/);
  assert.match(src, /selectScope[\s\S]{0,120}currentPage\s*=\s*1/);
  assert.match(src, /ihSearchInput[\s\S]{0,180}currentPage\s*=\s*1/);
  assert.match(src, /ihSortSelect[\s\S]{0,140}currentPage\s*=\s*1/);
  assert.match(src, /clearAllFilters[\s\S]{0,160}currentPage\s*=\s*1/);
  assert.match(src, /const targetPage = Math\.floor\(idx \/ pageSize\) \+ 1/);
});

/* ============================================================================
 * 3. Embed Mode Pagination Enhancer (public/js/iconhub-embed-bridge.js)
 * ============================================================================ */
function createMockEmbedSandbox({ initialCardCount = 120, savedPageSize = null } = {}) {
  const storage = new Map();
  if (savedPageSize !== null) {
    storage.set('kuro_iconhub_embed_page_size', String(savedPageSize));
  }

  class MockClassList {
    constructor(initial = []) {
      this._set = new Set(initial);
    }
    add(...cls) {
      cls.forEach((c) => this._set.add(c));
    }
    remove(...cls) {
      cls.forEach((c) => this._set.delete(c));
    }
    contains(c) {
      return this._set.has(c);
    }
    toggle(c, force) {
      if (force === undefined) {
        if (this._set.has(c)) {
          this._set.delete(c);
          return false;
        }
        this._set.add(c);
        return true;
      }
      if (force) this._set.add(c);
      else this._set.delete(c);
      return Boolean(force);
    }
  }

  class MockElement {
    constructor(tagName, { id = '', classes = [], attrs = {}, textContent = '' } = {}) {
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this.id = id;
      this.className = classes.join(' ');
      this.classList = new MockClassList(classes);
      this.attrs = { ...attrs };
      this.dataset = {};
      for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = v;
        }
      }
      this.children = [];
      this.parentNode = null;
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.innerHTML = '';
      this.textContent = textContent;
      this._listeners = new Map();
      this.scrollCalls = [];
    }
    getAttribute(name) {
      if (name === 'id') return this.id;
      return name in this.attrs ? this.attrs[name] : null;
    }
    setAttribute(name, value) {
      if (name === 'id') this.id = String(value);
      this.attrs[name] = String(value);
    }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    get previousElementSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx > 0 ? this.parentNode.children[idx - 1] : null;
    }
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx < this.parentNode.children.length - 1
        ? this.parentNode.children[idx + 1]
        : null;
    }
    insertAdjacentElement(pos, el) {
      if (pos === 'afterend' && this.parentNode) {
        if (el.parentNode) {
          const oldIdx = el.parentNode.children.indexOf(el);
          if (oldIdx >= 0) el.parentNode.children.splice(oldIdx, 1);
        }
        const idx = this.parentNode.children.indexOf(this);
        el.parentNode = this.parentNode;
        this.parentNode.children.splice(idx + 1, 0, el);
      }
      return el;
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    }
    dispatchEvent(event) {
      const list = this._listeners.get(event.type) || [];
      for (const fn of list) fn(event);
    }
    closest(selector) {
      const parts = selector.split(',').map((s) => s.trim());
      let cur = this;
      while (cur) {
        for (const p of parts) {
          if (p.startsWith('.') && cur.classList.contains(p.slice(1))) return cur;
          if (p.startsWith('#') && cur.id === p.slice(1)) return cur;
          if (p.startsWith('[') && p.endsWith(']')) {
            const attr = p.slice(1, -1);
            if (cur.getAttribute(attr) !== null) return cur;
          }
        }
        cur = cur.parentNode;
      }
      return null;
    }
    querySelector(selector) {
      if (selector.includes('strong') && this._titleEl) return this._titleEl;
      if (selector === 'img' && this._imgEl) return this._imgEl;
      return null;
    }
    scrollTo(opts) {
      this.scrollCalls.push(opts);
    }
  }

  const contentSection = new MockElement('section', { classes: ['content'] });
  const iconGrid = new MockElement('div', { id: 'iconGrid' });
  contentSection.appendChild(iconGrid);

  const observers = [];
  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.targets = [];
      observers.push(this);
    }
    observe(target, opts) {
      this.targets.push({ target, opts });
    }
    disconnect() {
      this.targets = [];
    }
    trigger(target) {
      if (this.targets.some((t) => t.target === target)) {
        this.cb([{ type: 'childList', target }], this);
      }
    }
  }

  function makeCard(index, { selected = false } = {}) {
    const classes = ['icon-card', 'group-card'];
    if (selected) classes.push('selected', 'active');
    const card = new MockElement('article', {
      classes,
      attrs: { 'data-id': `icon-${index}` },
      textContent: `App ${index}`,
    });
    card._titleEl = new MockElement('strong', { textContent: `App ${index}` });
    card._imgEl = new MockElement('img', { attrs: { src: `/icons/app-${index}.svg?v=1` } });
    return card;
  }

  function populateGrid(count, { selectedIndex = -1 } = {}) {
    iconGrid.children = [];
    for (let i = 1; i <= count; i++) {
      iconGrid.appendChild(makeCard(i, { selected: i === selectedIndex }));
    }
    for (const obs of observers) obs.trigger(iconGrid);
  }

  const docListeners = new Map();
  const documentMock = {
    readyState: 'complete',
    documentElement: { dataset: {} },
    getElementById(id) {
      if (id === 'iconGrid') return iconGrid;
      return contentSection.children.find((c) => c.id === id) || null;
    },
    querySelector(sel) {
      if (sel === 'section.content' || sel === '.content') return contentSection;
      return null;
    },
    createElement(tag) {
      return new MockElement(tag);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatch(type, event) {
      const list = docListeners.get(type) || [];
      for (const fn of list) fn({ type, ...event });
    },
  };

  const rafQueue = [];
  const windowMock = {
    location: { origin: 'http://localhost:8080', href: 'http://localhost:8080/iconhub-embed/' },
    parent: null,
    fetch: () => Promise.resolve({ ok: true }),
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    addEventListener() {},
    requestAnimationFrame(fn) {
      rafQueue.push(fn);
      return rafQueue.length;
    },
  };
  windowMock.parent = windowMock;

  const sandbox = {
    window: windowMock,
    document: documentMock,
    MutationObserver: MockMutationObserver,
    URL,
    Set,
    Map,
    Number,
    Math,
    String,
    Array,
    Object,
    Boolean,
    setTimeout,
  };

  populateGrid(initialCardCount);
  const code = fs.readFileSync(BRIDGE_JS, 'utf8');
  vm.runInNewContext(code, sandbox, { filename: BRIDGE_JS });

  function flushRaf() {
    while (rafQueue.length) {
      const fn = rafQueue.shift();
      fn();
    }
  }

  return {
    window: windowMock,
    document: documentMock,
    contentSection,
    iconGrid,
    storage,
    populateGrid,
    flushRaf,
    MockElement,
    getPagerEl: () => documentMock.getElementById('ihEmbedPagination'),
    getVisibleCardIds: () =>
      iconGrid.children
        .filter((c) => !c.classList.contains('ih-pg-hidden'))
        .map((c) => c.getAttribute('data-id')),
  };
}

test('embed bridge: 非侵入分页保留全部 DOM 节点、点卡片重绘不跳页、筛选重置、删减钳制与每页条数持久化', () => {
  const src = fs.readFileSync(BRIDGE_JS, 'utf8');
  assert.match(src, /initEmbedGridPagination/);
  assert.match(src, /kuro_iconhub_embed_page_size/);
  assert.match(src, /ih-pg-hidden/);
  assert.match(src, /ihEmbedPagination/);
  assert.match(src, /MutationObserver/);

  const env = createMockEmbedSandbox({ initialCardCount: 120 });
  const pager = env.window.__homenetIconHubEmbedPager;
  assert.ok(pager, '应挂载 __homenetIconHubEmbedPager 控制器');

  // 1. Initial render: 120 cards total, pageSize=48, page=1 -> 48 visible, 120 nodes preserved
  assert.equal(env.iconGrid.children.length, 120, '严禁删除上游 #iconGrid 中的 DOM 节点');
  const p1Ids = env.getVisibleCardIds();
  assert.equal(p1Ids.length, 48);
  assert.equal(p1Ids[0], 'icon-1');
  assert.equal(p1Ids[47], 'icon-48');
  const pagerEl = env.getPagerEl();
  assert.ok(pagerEl, '应在 #iconGrid 下方创建 #ihEmbedPagination');
  assert.equal(pagerEl.hidden, false);
  assert.match(pagerEl.innerHTML, /1\/3/);

  // 2. Turn to page 3 -> cards 97..120 visible (24 cards), scrolls content to top
  pager.goToPage(3);
  const p3Ids = env.getVisibleCardIds();
  assert.equal(p3Ids.length, 24);
  assert.equal(p3Ids[0], 'icon-97');
  assert.equal(p3Ids[23], 'icon-120');
  assert.equal(env.contentSection.scrollCalls.length, 1);
  assert.equal(env.contentSection.scrollCalls[0].top, 0);
  assert.equal(env.contentSection.scrollCalls[0].behavior, 'smooth');

  // 3. CRITICAL: Clicking a card on page 3 triggers upstream renderGrid() which rebuilds DOM
  //    and toggles .selected/.active class, while card IDs stay identical -> MUST stay on page 3!
  env.populateGrid(120, { selectedIndex: 105 });
  env.flushRaf();
  assert.equal(pager.getState().currentPage, 3, '点卡片触发上游重绘时绝不能跳回第 1 页');
  const afterSelectIds = env.getVisibleCardIds();
  assert.equal(afterSelectIds.length, 24);
  assert.equal(afterSelectIds[0], 'icon-97');
  assert.equal(afterSelectIds[23], 'icon-120');

  // 4. Shrinking card count (e.g., deletion from 120 -> 60 while on page 3) clamps to page 2
  env.populateGrid(60);
  env.flushRaf();
  assert.equal(pager.getState().currentPage, 2, '卡片数减少导致总页数变小时应自动钳制到最后一页');
  assert.equal(env.getVisibleCardIds().length, 12);
  assert.equal(env.getVisibleCardIds()[0], 'icon-49');

  // 5. Filter / search / category click resets to page 1
  const searchTarget = new env.MockElement('input', { id: 'searchInput' });
  env.document.dispatch('input', { target: searchTarget });
  env.populateGrid(100);
  env.flushRaf();
  assert.equal(pager.getState().currentPage, 1, '搜索输入后应重置到第 1 页');
  assert.equal(env.getVisibleCardIds()[0], 'icon-1');

  // Navigate to page 2, then click category .nav-item -> resets to page 1
  pager.goToPage(2);
  assert.equal(pager.getState().currentPage, 2);
  const navBtn = new env.MockElement('button', {
    classes: ['nav-item'],
    attrs: { 'data-category': 'network' },
  });
  env.document.dispatch('click', { target: navBtn });
  env.populateGrid(80);
  env.flushRaf();
  assert.equal(pager.getState().currentPage, 1, '切换分类后应重置到第 1 页');

  // 6. Switch pageSize: 24 -> 96 -> 0 (全部), persisted in localStorage
  pager.setPageSize(24);
  assert.equal(env.storage.get('kuro_iconhub_embed_page_size'), '24');
  assert.equal(env.getVisibleCardIds().length, 24);

  pager.setPageSize(96);
  assert.equal(env.storage.get('kuro_iconhub_embed_page_size'), '96');
  assert.equal(env.getVisibleCardIds().length, 80); // 80 < 96

  pager.setPageSize(0);
  assert.equal(env.storage.get('kuro_iconhub_embed_page_size'), '0');
  assert.equal(env.getVisibleCardIds().length, 80);
  assert.match(pagerEl.innerHTML, /已展示全部/);

  // 7. Empty result hides pagination bar
  env.populateGrid(0);
  env.flushRaf();
  assert.equal(pagerEl.hidden, true);
  assert.equal(pagerEl.innerHTML, '');
});

test('embed bridge: 从 localStorage 恢复用户每页数量偏好', () => {
  const env = createMockEmbedSandbox({ initialCardCount: 60, savedPageSize: 24 });
  assert.equal(env.window.__homenetIconHubEmbedPager.getState().pageSize, 24);
  assert.equal(env.getVisibleCardIds().length, 24);
});

/* ============================================================================
 * 4. CSS Integrity & Theme Guardrails
 * ============================================================================ */
test('css: iconhub-embed-theme.css 与 iconhub-workbench.css 花括号平衡、无 backdrop-filter、无壁纸', () => {
  const embedCss = assertBalancedCssBraces(EMBED_CSS);
  const workbenchCss = assertBalancedCssBraces(WORKBENCH_CSS);

  for (const [name, css] of [
    ['iconhub-embed-theme.css', embedCss],
    ['iconhub-workbench.css', workbenchCss],
  ]) {
    assert.doesNotMatch(
      css,
      /(?:-webkit-)?backdrop-filter\s*:/i,
      `${name} 严禁引入 backdrop-filter / -webkit-backdrop-filter`
    );
    assert.doesNotMatch(
      css,
      /bg-xiaohei-(?:day|night)/i,
      `${name} 严禁引入 bg-xiaohei-day/night 壁纸`
    );
  }

  assert.match(embedCss, /\.ih-pg-hidden\s*\{\s*display:\s*none\s*!important;\s*\}/);
  assert.match(embedCss, /#ihEmbedPagination/);
  assert.match(workbenchCss, /\.ih-pagination-host/);
  assert.match(workbenchCss, /\.ih-pg-jump/);
});
