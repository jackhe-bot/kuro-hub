/**
 * HomeNet Hub — IconHub Embed Bridge
 * Runs inside /iconhub-embed/ right before original ./app.js and ./manager.js.
 *  - Rewrites /api/* fetch calls to /iconhub-embed/api/* with credentials: 'same-origin'
 *  - Rewrites <a href="/api/..."> (e.g. /api/backup/export) to /iconhub-embed/api/...
 *  - Prevents .brand href="#" hash mutation and selects the "all" category cleanly
 *  - Syncs Apple Porcelain (light) / Apple Graphite (dark) theme from parent HomeNet Hub
 *  - Notifies parent shell on successful mutating API requests so sidebar badge stays fresh
 */
(function initIconHubEmbedBridge() {
  if (window.__homenetIconHubEmbedBridge) return;
  window.__homenetIconHubEmbedBridge = true;

  const EMBED_PREFIX = '/iconhub-embed';
  const API_PATH_RE = /^\/api(?:\/|\?|$)/;
  const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

  function normalizeTheme(raw) {
    return raw === 'dark' ? 'dark' : 'light';
  }

  function applyTheme(rawTheme) {
    const theme = normalizeTheme(rawTheme);
    document.documentElement.dataset.theme = theme;
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#0B0E14' : '#F2F5FA');
    }
  }

  function readParentTheme() {
    try {
      if (window.parent && window.parent !== window) {
        const parentTheme = window.parent.document?.documentElement?.dataset?.theme;
        if (parentTheme === 'dark' || parentTheme === 'light') {
          return parentTheme;
        }
      }
    } catch {
      // Fall back to light theme when parent document cannot be inspected
    }
    return 'light';
  }

  function rewriteApiUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) {
      return { url: rawUrl, rewritten: false };
    }
    if (rawUrl.startsWith(EMBED_PREFIX + '/api')) {
      return { url: rawUrl, rewritten: false };
    }
    if (API_PATH_RE.test(rawUrl)) {
      return { url: EMBED_PREFIX + rawUrl, rewritten: true };
    }
    const origin = window.location.origin;
    if (rawUrl.startsWith(origin + '/api')) {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.origin === origin && API_PATH_RE.test(parsed.pathname)) {
          return {
            url: `${origin}${EMBED_PREFIX}${parsed.pathname}${parsed.search}${parsed.hash}`,
            rewritten: true,
          };
        }
      } catch {
        // Ignore malformed URLs and pass through untouched
      }
    }
    return { url: rawUrl, rewritten: false };
  }

  function isEmbedApiUrl(rawUrl) {
    if (typeof rawUrl !== 'string' || !rawUrl) return false;
    try {
      const parsed = new URL(rawUrl, window.location.href);
      return (
        parsed.origin === window.location.origin &&
        (parsed.pathname === `${EMBED_PREFIX}/api` || parsed.pathname.startsWith(`${EMBED_PREFIX}/api/`))
      );
    } catch {
      return false;
    }
  }

  function notifyParentLibraryUpdated() {
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'iconhub-library-updated' }, window.location.origin);
      }
    } catch {
      // Ignore postMessage failure in standalone contexts
    }
  }

  // 1. Apply initial theme synchronously and subscribe to live theme updates
  applyTheme(readParentTheme());

  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin) return;
    if (!event.data || event.data.type !== 'homenet-theme') return;
    applyTheme(event.data.theme);
  });

  // 2. Wrap window.fetch cleanly before original app.js & manager.js execute
  const nativeFetch = window.fetch.bind(window);
  window.fetch = function bridgedFetch(input, init) {
    let nextInput = input;
    let targetUrl = '';
    let rewritten = false;

    if (typeof input === 'string') {
      const res = rewriteApiUrl(input);
      nextInput = res.url;
      targetUrl = res.url;
      rewritten = res.rewritten;
    } else if (typeof URL !== 'undefined' && input instanceof URL) {
      const res = rewriteApiUrl(input.href);
      nextInput = res.rewritten ? res.url : input;
      targetUrl = res.url;
      rewritten = res.rewritten;
    } else if (typeof Request !== 'undefined' && input instanceof Request) {
      const res = rewriteApiUrl(input.url);
      if (res.rewritten) {
        nextInput = new Request(res.url, input);
        targetUrl = res.url;
        rewritten = true;
      } else {
        targetUrl = input.url;
      }
    }

    const hitsEmbedApi = rewritten || isEmbedApiUrl(targetUrl);
    const nextInit = hitsEmbedApi
      ? Object.assign({}, init || {}, { credentials: 'same-origin' })
      : init;

    const method = String(
      (nextInit && nextInit.method) ||
        (typeof Request !== 'undefined' && nextInput instanceof Request ? nextInput.method : 'GET')
    ).toUpperCase();

    const fetchPromise = nativeFetch(nextInput, nextInit);

    if (hitsEmbedApi && MUTATING_METHODS.has(method)) {
      return fetchPromise.then((response) => {
        if (response && response.ok) {
          notifyParentLibraryUpdated();
        }
        return response;
      });
    }

    return fetchPromise;
  };

  // 3. Rewrite <a href="/api/..."> links (e.g. /api/backup/export) and handle .brand clicks
  function rewriteAnchorIfNeeded(anchor) {
    if (!anchor) return false;
    const rawHref = anchor.getAttribute('href') || '';
    const res = rewriteApiUrl(rawHref);
    if (res.rewritten) {
      anchor.setAttribute('href', res.url);
      return true;
    }
    return false;
  }

  document.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      const anchor = target && typeof target.closest === 'function' ? target.closest('a[href]') : null;
      if (!anchor) return;

      if (anchor.classList.contains('brand')) {
        event.preventDefault();
        const allCategoryBtn = document.querySelector('.nav-item[data-category="all"]');
        if (allCategoryBtn && typeof allCategoryBtn.click === 'function') {
          allCategoryBtn.click();
        }
        return;
      }

      rewriteAnchorIfNeeded(anchor);
    },
    true
  );

  // Also rewrite before context-menu / middle-click so "Save link as" targets /iconhub-embed/api/...
  for (const evtName of ['auxclick', 'contextmenu']) {
    document.addEventListener(
      evtName,
      (event) => {
        const target = event.target;
        const anchor = target && typeof target.closest === 'function' ? target.closest('a[href]') : null;
        if (anchor) rewriteAnchorIfNeeded(anchor);
      },
      true
    );
  }

  // 4. Non-intrusive client-side pagination enhancer for upstream iconhub-engine #iconGrid
  const EMBED_PAGE_SIZE_KEY = 'kuro_iconhub_embed_page_size';
  const EMBED_PAGE_SIZES = [24, 48, 96, 0]; // 0 = show all
  const DEFAULT_EMBED_PAGE_SIZE = 48;
  const HIDDEN_CLASS = 'ih-pg-hidden';
  const PAGER_ID = 'ihEmbedPagination';

  function loadEmbedPageSize() {
    try {
      const raw = window.localStorage?.getItem(EMBED_PAGE_SIZE_KEY);
      if (raw === null || raw === undefined || raw === '') return DEFAULT_EMBED_PAGE_SIZE;
      if (raw === 'all' || raw === '0') return 0;
      const num = Number(raw);
      if (EMBED_PAGE_SIZES.includes(num)) return num;
    } catch {
      // ignore storage errors
    }
    return DEFAULT_EMBED_PAGE_SIZE;
  }

  function saveEmbedPageSize(size) {
    try {
      window.localStorage?.setItem(EMBED_PAGE_SIZE_KEY, String(size));
    } catch {
      // ignore storage errors
    }
  }

  function buildEmbedVisiblePages(cur, total) {
    if (total <= 7) {
      const all = [];
      for (let i = 1; i <= total; i++) all.push(i);
      return all;
    }
    const out = [1];
    const start = Math.max(2, cur - 1);
    const end = Math.min(total - 1, cur + 1);
    if (start > 2) out.push('…');
    for (let i = start; i <= end; i++) out.push(i);
    if (end < total - 1) out.push('…');
    out.push(total);
    return out;
  }

  function getGridCards(grid) {
    if (!grid || !grid.children) return [];
    const out = [];
    for (let i = 0; i < grid.children.length; i++) {
      const child = grid.children[i];
      if (child && child.nodeType === 1 && child.id !== PAGER_ID) {
        out.push(child);
      }
    }
    return out;
  }

  function computeCardsSignature(cards) {
    return cards
      .map((card) => {
        const ds = card.dataset || {};
        const id =
          ds.id ||
          ds.slug ||
          ds.groupId ||
          ds.group ||
          (typeof card.getAttribute === 'function'
            ? card.getAttribute('data-id') ||
              card.getAttribute('data-slug') ||
              card.getAttribute('data-group-id') ||
              card.getAttribute('data-group') ||
              ''
            : '');
        if (id) return String(id);

        const titleEl =
          typeof card.querySelector === 'function'
            ? card.querySelector('.group-info strong, strong, .card-title')
            : null;
        const rawText = (titleEl ? titleEl.textContent : card.textContent) || '';
        const label = String(rawText).replace(/\s+/g, ' ').trim().slice(0, 32);
        const imgEl = typeof card.querySelector === 'function' ? card.querySelector('img') : null;
        const src = imgEl && typeof imgEl.getAttribute === 'function'
          ? String(imgEl.getAttribute('src') || '').split('?')[0].slice(-40)
          : '';
        return src ? `${label}#${src}` : label;
      })
      .join('|');
  }

  function scrollEmbedContentToTop() {
    const content = document.querySelector('section.content') || document.querySelector('.content');
    if (!content) return;
    if (typeof content.scrollTo === 'function') {
      try {
        content.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      } catch {
        // fallback below
      }
    }
    if ('scrollTop' in content) {
      content.scrollTop = 0;
    }
  }

  function initEmbedGridPagination() {
    if (window.__homenetIconHubEmbedPager) return window.__homenetIconHubEmbedPager;

    let currentPage = 1;
    let pageSize = loadEmbedPageSize();
    let lastSignature = '';
    let pendingResetPage = false;
    let syncScheduled = false;
    let gridObserver = null;
    let bootObserver = null;
    let observedGrid = null;
    let pagerEl = null;

    function ensurePagerElement(grid) {
      if (!pagerEl) {
        pagerEl = document.getElementById(PAGER_ID);
      }
      if (!pagerEl) {
        pagerEl = document.createElement('nav');
        pagerEl.id = PAGER_ID;
        pagerEl.className = 'ih-embed-pagination';
        pagerEl.setAttribute('aria-label', '图标库分页');
        pagerEl.hidden = true;
        bindPagerEvents(pagerEl);
      }
      if (grid && grid.parentNode && pagerEl.previousElementSibling !== grid) {
        if (typeof grid.insertAdjacentElement === 'function') {
          grid.insertAdjacentElement('afterend', pagerEl);
        } else {
          grid.parentNode.insertBefore(pagerEl, grid.nextSibling);
        }
      }
      return pagerEl;
    }

    function renderPagerUi(el, state) {
      const { total, page, totalPages, size, start, end } = state;
      if (total <= 0) {
        el.hidden = true;
        el.innerHTML = '';
        return;
      }
      el.hidden = false;

      const sizeOptions = [
        { val: 24, label: '24 / 页' },
        { val: 48, label: '48 / 页' },
        { val: 96, label: '96 / 页' },
        { val: 0, label: '全部' },
      ];

      const summaryHtml =
        size === 0
          ? `<span>共 <strong class="ih-epg-mono">${total}</strong> 个图标</span><span class="ih-epg-dot" aria-hidden="true">·</span><span>已展示全部</span>`
          : totalPages <= 1
            ? `<span>共 <strong class="ih-epg-mono">${total}</strong> 个图标</span><span class="ih-epg-dot" aria-hidden="true">·</span><span>第 <strong class="ih-epg-mono">1/1</strong> 页</span>`
            : `<span>共 <strong class="ih-epg-mono">${total}</strong> 个图标</span><span class="ih-epg-dot" aria-hidden="true">·</span><span>第 <strong class="ih-epg-mono">${start + 1}–${end}</strong> 个</span><span class="ih-epg-dot" aria-hidden="true">·</span><span>第 <strong class="ih-epg-mono">${page}/${totalPages}</strong> 页</span>`;

      let navHtml = '';
      if (totalPages > 1) {
        const nums = buildEmbedVisiblePages(page, totalPages);
        const pageBtns = nums
          .map((n) =>
            n === '…'
              ? `<span class="ih-epg-ellipsis" aria-hidden="true">…</span>`
              : `<button type="button" class="ih-epg-btn ${n === page ? 'active' : ''}" data-epg-page="${n}" aria-current="${n === page ? 'page' : 'false'}">${n}</button>`
          )
          .join('');

        navHtml = `
          <div class="ih-epg-nav" role="group" aria-label="页码导航">
            <button type="button" class="ih-epg-btn" data-epg-page="1" ${page <= 1 ? 'disabled' : ''} aria-label="首页" title="首页">«</button>
            <button type="button" class="ih-epg-btn" data-epg-page="${page - 1}" ${page <= 1 ? 'disabled' : ''} aria-label="上一页" title="上一页">‹</button>
            ${pageBtns}
            <button type="button" class="ih-epg-btn" data-epg-page="${page + 1}" ${page >= totalPages ? 'disabled' : ''} aria-label="下一页" title="下一页">›</button>
            <button type="button" class="ih-epg-btn" data-epg-page="${totalPages}" ${page >= totalPages ? 'disabled' : ''} aria-label="末页" title="末页">»</button>
          </div>
          <form class="ih-epg-jump" data-epg-jump="1" aria-label="跳转页码">
            <label class="ih-epg-jump-label">跳至</label>
            <input type="number" class="ih-epg-jump-input" data-epg-jump-input="1" min="1" max="${totalPages}" value="${page}" inputmode="numeric" aria-label="目标页码" />
            <button type="submit" class="ih-epg-jump-btn">跳转</button>
          </form>
        `;
      }

      el.innerHTML = `
        <div class="ih-epg-bar">
          <div class="ih-epg-info">${summaryHtml}</div>
          <div class="ih-epg-controls">
            <label class="ih-epg-size-wrap">
              <span class="ih-epg-size-label">每页</span>
              <select class="ih-epg-size-select" data-epg-size="1" aria-label="每页显示数量">
                ${sizeOptions
                  .map(
                    (opt) =>
                      `<option value="${opt.val}" ${opt.val === size ? 'selected' : ''}>${opt.label}</option>`
                  )
                  .join('')}
              </select>
            </label>
            ${navHtml}
          </div>
        </div>
      `;
    }

    function applyPagination(options) {
      const scrollTop = Boolean(options && options.scrollTop);
      const grid = document.getElementById('iconGrid');
      if (!grid) return null;

      if (observedGrid !== grid) {
        attachGridObserver(grid);
      }

      const el = ensurePagerElement(grid);
      const cards = getGridCards(grid);
      const total = cards.length;

      if (total === 0) {
        lastSignature = '';
        currentPage = 1;
        pendingResetPage = false;
        renderPagerUi(el, { total: 0, page: 1, totalPages: 1, size: pageSize, start: 0, end: 0 });
        return { total: 0, page: 1, totalPages: 1, pageSize };
      }

      const nextSignature = computeCardsSignature(cards);
      if (pendingResetPage) {
        currentPage = 1;
        pendingResetPage = false;
      }
      // Note: When nextSignature === lastSignature (e.g. clicking a card to open Inspector triggers
      // upstream renderGrid() with the exact same card set), currentPage is preserved intact.
      lastSignature = nextSignature;

      const totalPages = pageSize === 0 ? 1 : Math.max(1, Math.ceil(total / pageSize));
      if (currentPage > totalPages) currentPage = totalPages;
      if (currentPage < 1) currentPage = 1;

      const start = pageSize === 0 ? 0 : (currentPage - 1) * pageSize;
      const end = pageSize === 0 ? total : Math.min(start + pageSize, total);

      for (let i = 0; i < total; i++) {
        const shouldHide = pageSize !== 0 && (i < start || i >= end);
        const hasHidden = cards[i].classList.contains(HIDDEN_CLASS);
        if (hasHidden !== shouldHide) {
          cards[i].classList.toggle(HIDDEN_CLASS, shouldHide);
        }
      }

      renderPagerUi(el, {
        total,
        page: currentPage,
        totalPages,
        size: pageSize,
        start,
        end,
      });

      if (scrollTop) {
        scrollEmbedContentToTop();
      }

      return { total, page: currentPage, totalPages, pageSize, start, end };
    }

    function scheduleSync() {
      if (syncScheduled) return;
      syncScheduled = true;
      const run = () => {
        syncScheduled = false;
        applyPagination({ scrollTop: false });
      };
      if (typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(run);
      } else if (typeof queueMicrotask === 'function') {
        queueMicrotask(run);
      } else {
        setTimeout(run, 0);
      }
    }

    function goToPage(nextPage, options) {
      const target = Math.floor(Number(nextPage));
      if (!Number.isFinite(target)) return;
      pendingResetPage = false;
      currentPage = Math.max(1, target);
      applyPagination({ scrollTop: options?.scrollTop !== false });
    }

    function setPageSize(nextSize, options) {
      const parsed = nextSize === 'all' ? 0 : Number(nextSize);
      if (!EMBED_PAGE_SIZES.includes(parsed)) return;
      pageSize = parsed;
      saveEmbedPageSize(pageSize);
      currentPage = 1;
      pendingResetPage = false;
      applyPagination({ scrollTop: options?.scrollTop !== false });
    }

    function bindPagerEvents(el) {
      el.addEventListener('click', (event) => {
        const target = event.target;
        const btn = target && typeof target.closest === 'function' ? target.closest('[data-epg-page]') : null;
        if (!btn || btn.disabled) return;
        const pageNum = Number(btn.getAttribute('data-epg-page'));
        if (Number.isFinite(pageNum) && pageNum !== currentPage) {
          goToPage(pageNum, { scrollTop: true });
        }
      });

      el.addEventListener('change', (event) => {
        const target = event.target;
        if (target && target.getAttribute && target.getAttribute('data-epg-size') === '1') {
          setPageSize(target.value, { scrollTop: true });
        }
      });

      el.addEventListener('submit', (event) => {
        const target = event.target;
        if (!target || !target.getAttribute || target.getAttribute('data-epg-jump') !== '1') return;
        event.preventDefault();
        const input = typeof target.querySelector === 'function' ? target.querySelector('[data-epg-jump-input]') : null;
        const pageNum = Number(input?.value);
        if (Number.isFinite(pageNum)) {
          goToPage(pageNum, { scrollTop: true });
        }
      });
    }

    function markFilterReset() {
      pendingResetPage = true;
      currentPage = 1;
      scheduleSync();
    }

    function bindFilterResetListeners() {
      document.addEventListener(
        'input',
        (event) => {
          const target = event.target;
          if (target && target.id === 'searchInput') {
            markFilterReset();
          }
        },
        true
      );

      document.addEventListener(
        'click',
        (event) => {
          const target = event.target;
          if (!target || typeof target.closest !== 'function') return;
          if (target.closest('.nav-item, .source-tab, #clearFilters, .breadcrumbs button')) {
            markFilterReset();
          }
        },
        true
      );

      document.addEventListener(
        'change',
        (event) => {
          const target = event.target;
          if (!target) return;
          const id = target.id || '';
          const isMobileNav = target.classList && target.classList.contains('mobile-nav');
          if (id === 'sortSelect' || id === 'filterCategory' || id === 'filterFormat' || isMobileNav) {
            markFilterReset();
          }
        },
        true
      );
    }

    function attachGridObserver(grid) {
      if (!grid || typeof MutationObserver === 'undefined') return;
      if (gridObserver) {
        gridObserver.disconnect();
      }
      observedGrid = grid;
      gridObserver = new MutationObserver(() => {
        scheduleSync();
      });
      gridObserver.observe(grid, { childList: true });
    }

    function bootstrap() {
      const grid = document.getElementById('iconGrid');
      if (grid) {
        if (bootObserver) {
          bootObserver.disconnect();
          bootObserver = null;
        }
        attachGridObserver(grid);
        applyPagination({ scrollTop: false });
        return true;
      }
      if (!bootObserver && typeof MutationObserver !== 'undefined' && document.documentElement) {
        bootObserver = new MutationObserver(() => {
          if (document.getElementById('iconGrid')) {
            bootstrap();
          }
        });
        bootObserver.observe(document.documentElement, { childList: true, subtree: true });
      }
      return false;
    }

    bindFilterResetListeners();

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
    } else {
      bootstrap();
    }

    const api = {
      getState: () => ({
        currentPage,
        pageSize,
        lastSignature,
        pendingResetPage,
      }),
      goToPage,
      setPageSize,
      syncNow: (opts) => applyPagination(opts),
      computeCardsSignature,
    };
    window.__homenetIconHubEmbedPager = api;
    return api;
  }

  initEmbedGridPagination();
})();
