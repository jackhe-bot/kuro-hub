/**
 * Kuro Hub — Zero-Dependency Variable-Height Virtual Scroll List
 *
 * Designed for long Agent Chat timelines on Desktop & iPad Safari:
 * - Fenwick Tree (Binary Indexed Tree) prefix-height cache for O(log N) updates & lookups
 * - ResizeObserver dynamic measurement of real rendered row heights
 * - Passive scroll listener + rAF coalescing + Safari rubber-band scroll clamping
 * - Scroll-anchor compensation when measured rows above viewport change height
 * - Pure `computeVisibleRange` helper exported for headless Node.js unit tests
 */

/**
 * Pure Fenwick Tree (Binary Indexed Tree) prefix-height index.
 * Supports O(N) build, O(log N) single-row height update, O(log N) prefix sum,
 * and amortized O(log N) append with dynamic typed-array growth.
 */
export class FenwickHeightIndex {
  /**
   * @param {number[] | Float64Array} [initialHeights]
   */
  constructor(initialHeights = []) {
    this._length = 0;
    this._capacity = 0;
    this._heights = new Float64Array(0);
    this._tree = new Float64Array(1);
    this._totalHeight = 0;
    this._offsetsCache = new Float64Array(0);
    this._offsetsDirty = true;
    this.reset(initialHeights);
  }

  get length() {
    return this._length;
  }

  get totalHeight() {
    return this._totalHeight;
  }

  /**
   * Rebuilds the entire index in O(N) time.
   * @param {number[] | Float64Array} heightsList
   */
  reset(heightsList = []) {
    const n = heightsList.length;
    const cap = Math.max(16, n);
    this._length = n;
    this._capacity = cap;
    this._heights = new Float64Array(cap);
    this._tree = new Float64Array(cap + 1);

    let total = 0;
    for (let i = 0; i < n; i += 1) {
      const h = Math.max(0, Number(heightsList[i]) || 0);
      this._heights[i] = h;
      this._tree[i + 1] += h;
      const parent = i + 1 + ((i + 1) & -(i + 1));
      if (parent <= cap) {
        this._tree[parent] += this._tree[i + 1];
      }
      total += h;
    }

    this._totalHeight = total;
    this._offsetsDirty = true;
  }

  /**
   * Updates height at `index` in O(log N) time. Returns the height delta.
   * @param {number} index
   * @param {number} nextHeight
   * @returns {number}
   */
  setHeight(index, nextHeight) {
    if (index < 0 || index >= this._length) return 0;
    const safeHeight = Math.max(0, Number(nextHeight) || 0);
    const delta = safeHeight - this._heights[index];
    if (delta === 0) return 0;

    this._heights[index] = safeHeight;
    this._totalHeight = Math.max(0, this._totalHeight + delta);
    this._addToTree(index + 1, delta);
    this._offsetsDirty = true;
    return delta;
  }

  /**
   * Appends extra item heights without rebuilding existing items.
   * @param {number[]} extraHeights
   */
  append(extraHeights = []) {
    const extraLen = extraHeights.length;
    if (extraLen === 0) return;

    const nextLen = this._length + extraLen;
    if (nextLen > this._capacity) {
      let nextCap = Math.max(16, this._capacity);
      while (nextCap < nextLen) nextCap *= 2;
      const prevHeights = this._heights;
      const prevLen = this._length;
      const combined = new Float64Array(nextLen);
      combined.set(prevHeights.subarray(0, prevLen), 0);
      for (let i = 0; i < extraLen; i += 1) {
        combined[prevLen + i] = Math.max(0, Number(extraHeights[i]) || 0);
      }
      this.reset(combined);
      return;
    }

    for (let i = 0; i < extraLen; i += 1) {
      const h = Math.max(0, Number(extraHeights[i]) || 0);
      const idx = this._length + i;
      this._heights[idx] = h;
      this._totalHeight += h;
      this._addToTree(idx + 1, h);
    }
    this._length = nextLen;
    this._offsetsDirty = true;
  }

  /**
   * @param {number} index
   * @returns {number}
   */
  heightOf(index) {
    if (index < 0 || index >= this._length) return 0;
    return this._heights[index];
  }

  /**
   * Returns top offset of `index` (sum of heights for `[0, index)`) in O(log N) time.
   * @param {number} index
   * @returns {number}
   */
  offsetOf(index) {
    const clamped = Math.max(0, Math.min(index, this._length));
    let sum = 0;
    for (let i = clamped; i > 0; i -= i & -i) {
      sum += this._tree[i];
    }
    return sum;
  }

  /**
   * Returns a cached Float64Array of length `N` containing item top offsets.
   * Rebuilt lazily only when heights have changed.
   * @returns {Float64Array}
   */
  getOffsets() {
    if (!this._offsetsDirty && this._offsetsCache.length === this._length) {
      return this._offsetsCache;
    }
    const n = this._length;
    const offsets = new Float64Array(n);
    let acc = 0;
    for (let i = 0; i < n; i += 1) {
      offsets[i] = acc;
      acc += this._heights[i];
    }
    this._offsetsCache = offsets;
    this._offsetsDirty = false;
    return offsets;
  }

  _addToTree(oneBasedIndex, delta) {
    const cap = this._capacity;
    for (let i = oneBasedIndex; i <= cap; i += i & -i) {
      this._tree[i] += delta;
    }
  }
}

/**
 * Pure helper computing the visible + overscanned item slice for a variable-height list.
 * Designed for direct unit testing in Node.js without any DOM dependency.
 *
 * @param {number[] | Float64Array} offsets - Monotonic top offset of each item (`length === itemCount`)
 * @param {number} totalHeight - Total height of all items in pixels
 * @param {number} scrollTop - Current scrollTop of the container (rubber-band values are safely clamped)
 * @param {number} viewportHeight - Visible viewport height of the container in pixels
 * @param {number} [overscan=6] - Number of extra rows to render above and below viewport
 * @returns {{
 *   start: number,
 *   end: number,
 *   startIndex: number,
 *   endIndex: number,
 *   visibleStart: number,
 *   visibleEnd: number,
 *   offsetTop: number,
 *   offsetBottom: number,
 *   totalHeight: number,
 * }}
 */
export function computeVisibleRange(offsets, totalHeight, scrollTop, viewportHeight, overscan = 6) {
  const count = offsets && typeof offsets.length === 'number' ? offsets.length : 0;
  const safeTotal = Math.max(0, Number(totalHeight) || 0);

  if (count === 0 || safeTotal <= 0) {
    return {
      start: 0,
      end: 0,
      startIndex: 0,
      endIndex: -1,
      visibleStart: 0,
      visibleEnd: -1,
      offsetTop: 0,
      offsetBottom: 0,
      totalHeight: count === 0 ? 0 : safeTotal,
    };
  }

  const safeViewport = Math.max(0, Number(viewportHeight) || 0);
  const safeOverscan = Math.max(0, Math.floor(Number.isFinite(Number(overscan)) ? Number(overscan) : 6));

  // Clamp scrollTop against [0, maxScrollTop] so iPad Safari elastic overscroll never blanks the viewport
  const maxScrollTop = Math.max(0, safeTotal - safeViewport);
  const rawScrollTop = Number(scrollTop) || 0;
  const effectiveScrollTop = Math.max(0, Math.min(rawScrollTop, maxScrollTop));
  const effectiveBottom = effectiveScrollTop + safeViewport;

  // Binary search: smallest index whose bottom edge > effectiveScrollTop
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const itemBottom = mid + 1 < count ? offsets[mid + 1] : safeTotal;
    if (itemBottom <= effectiveScrollTop) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const visibleStart = lo;

  // Binary search: largest index whose top offset < effectiveBottom
  let visibleEnd = visibleStart;
  if (safeViewport > 0) {
    let endLo = visibleStart;
    let endHi = count - 1;
    while (endLo < endHi) {
      const mid = (endLo + endHi + 1) >> 1;
      if (offsets[mid] < effectiveBottom) {
        endLo = mid;
      } else {
        endHi = mid - 1;
      }
    }
    visibleEnd = endLo;
  }

  const start = Math.max(0, visibleStart - safeOverscan);
  const end = Math.min(count, visibleEnd + 1 + safeOverscan);
  const offsetTop = offsets[start];
  const endOffset = end < count ? offsets[end] : safeTotal;
  const offsetBottom = Math.max(0, safeTotal - endOffset);

  return {
    start,
    end,
    startIndex: start,
    endIndex: end - 1,
    visibleStart,
    visibleEnd,
    offsetTop,
    offsetBottom,
    totalHeight: safeTotal,
  };
}

/**
 * Creates a variable-height virtual scroll list mounted inside `container`.
 *
 * @param {{
 *   container: HTMLElement,
 *   items?: any[],
 *   estimateHeight?: number | ((item: any, index: number) => number),
 *   renderItem: (item: any, index: number) => Node | string,
 *   overscan?: number,
 *   rowClassName?: string,
 * }} options
 */
export function createVirtualList({
  container,
  items = [],
  estimateHeight = 88,
  renderItem,
  overscan = 6,
  rowClassName = 'vl-row',
}) {
  if (!container) {
    throw new Error('createVirtualList requires a valid container element');
  }
  if (typeof renderItem !== 'function') {
    throw new Error('createVirtualList requires a renderItem(item, index) function');
  }

  const doc = container.ownerDocument || document;
  const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);

  let destroyed = false;
  let currentItems = [];
  let measuredFlags = new Uint8Array(0);
  const heightIndex = new FenwickHeightIndex();
  const renderedRows = new Map(); // index -> HTMLElement

  let lastRange = computeVisibleRange([], 0, 0, 0, overscan);
  let rafId = 0;
  let pinToBottomPending = false;

  // Disable browser scroll-anchoring inside the virtual container to prevent double compensation
  if (container.style) {
    container.style.overflowAnchor = 'none';
    if (!container.style.webkitOverflowScrolling) {
      container.style.webkitOverflowScrolling = 'touch';
    }
  }

  const innerEl = doc.createElement('div');
  innerEl.className = 'vl-inner';
  innerEl.style.position = 'relative';
  innerEl.style.width = '100%';
  innerEl.style.minHeight = '0px';
  innerEl.style.contain = 'layout style';

  const stageEl = doc.createElement('div');
  stageEl.className = 'vl-stage';
  stageEl.style.position = 'absolute';
  stageEl.style.top = '0';
  stageEl.style.left = '0';
  stageEl.style.right = '0';
  stageEl.style.willChange = 'transform';

  innerEl.appendChild(stageEl);
  container.appendChild(innerEl);

  function resolveEstimate(item, index) {
    if (typeof estimateHeight === 'function') {
      const v = Number(estimateHeight(item, index));
      return Number.isFinite(v) && v > 0 ? v : 88;
    }
    const v = Number(estimateHeight);
    return Number.isFinite(v) && v > 0 ? v : 88;
  }

  function getViewportHeight() {
    const h = container.clientHeight || 0;
    if (h > 0) return h;
    if (typeof container.getBoundingClientRect === 'function') {
      return Math.max(0, container.getBoundingClientRect().height || 0);
    }
    return 0;
  }

  const rowResizeObserver =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => {
          if (destroyed) return;
          let heightChanged = false;
          let scrollAnchorDelta = 0;

          for (const entry of entries) {
            const el = entry.target;
            const idx = Number(el?.dataset?.vlIndex);
            if (!Number.isInteger(idx) || idx < 0 || idx >= currentItems.length) continue;

            let measured = 0;
            if (Array.isArray(entry.borderBoxSize) && entry.borderBoxSize.length > 0) {
              measured = entry.borderBoxSize[0].blockSize;
            } else if (entry.borderBoxSize && typeof entry.borderBoxSize.blockSize === 'number') {
              measured = entry.borderBoxSize.blockSize;
            } else if (entry.contentRect) {
              measured = entry.contentRect.height;
            } else if (typeof el.getBoundingClientRect === 'function') {
              measured = el.getBoundingClientRect().height;
            }

            if (!Number.isFinite(measured) || measured <= 0) continue;
            // Snap to integer pixels to prevent subpixel ResizeObserver feedback loops on Retina/iPad
            const snapped = Math.ceil(measured);
            const prev = heightIndex.heightOf(idx);
            if (Math.abs(snapped - prev) < 0.5) {
              measuredFlags[idx] = 1;
              continue;
            }

            const delta = heightIndex.setHeight(idx, snapped);
            measuredFlags[idx] = 1;
            if (delta !== 0) {
              heightChanged = true;
              if (idx < lastRange.visibleStart && container.scrollTop > 0) {
                scrollAnchorDelta += delta;
              }
            }
          }

          if (heightChanged) {
            innerEl.style.height = `${heightIndex.totalHeight}px`;
            if (pinToBottomPending) {
              container.scrollTop = Math.max(0, heightIndex.totalHeight - getViewportHeight());
            } else if (scrollAnchorDelta !== 0) {
              container.scrollTop = Math.max(0, container.scrollTop + scrollAnchorDelta);
            }
            scheduleRender();
          }
        })
      : null;

  const containerResizeObserver =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          if (!destroyed) scheduleRender();
        })
      : null;

  if (containerResizeObserver) {
    containerResizeObserver.observe(container);
  }

  function unmountRow(index) {
    const rowEl = renderedRows.get(index);
    if (!rowEl) return;
    if (rowResizeObserver) rowResizeObserver.unobserve(rowEl);
    rowEl.remove();
    renderedRows.delete(index);
  }

  function clearAllRows() {
    for (const rowEl of renderedRows.values()) {
      if (rowResizeObserver) rowResizeObserver.unobserve(rowEl);
      rowEl.remove();
    }
    renderedRows.clear();
  }

  function buildRowElement(index) {
    const rowEl = doc.createElement('div');
    if (rowClassName) rowEl.className = rowClassName;
    rowEl.dataset.vlIndex = String(index);
    const rendered = renderItem(currentItems[index], index);
    if (rendered !== null && rendered !== undefined) {
      if (typeof rendered === 'string') {
        rowEl.innerHTML = rendered;
      } else if (typeof rendered === 'object' && 'nodeType' in rendered) {
        rowEl.appendChild(rendered);
      } else {
        rowEl.textContent = String(rendered);
      }
    }
    return rowEl;
  }

  function renderNow() {
    if (destroyed) return;
    rafId = 0;

    const totalHeight = heightIndex.totalHeight;
    innerEl.style.height = `${totalHeight}px`;

    const offsets = heightIndex.getOffsets();
    const viewportHeight = getViewportHeight();
    const range = computeVisibleRange(offsets, totalHeight, container.scrollTop, viewportHeight, overscan);
    lastRange = range;

    // Remove rows that moved outside [range.start, range.end)
    for (const idx of renderedRows.keys()) {
      if (idx < range.start || idx >= range.end) {
        unmountRow(idx);
      }
    }

    if (range.start >= range.end) {
      stageEl.style.transform = 'translate3d(0, 0px, 0)';
      return;
    }

    // Mount missing rows and keep DOM order strictly ascending without recreating existing nodes
    let cursorNode = stageEl.firstChild;
    for (let idx = range.start; idx < range.end; idx += 1) {
      let rowEl = renderedRows.get(idx);
      if (!rowEl) {
        rowEl = buildRowElement(idx);
        renderedRows.set(idx, rowEl);
        if (rowResizeObserver) rowResizeObserver.observe(rowEl);
      }

      if (rowEl !== cursorNode) {
        stageEl.insertBefore(rowEl, cursorNode);
      } else {
        cursorNode = cursorNode.nextSibling;
      }
    }

    stageEl.style.transform = `translate3d(0, ${range.offsetTop}px, 0)`;

    // Fallback synchronous height check when ResizeObserver is unavailable
    if (!rowResizeObserver) {
      let updated = false;
      for (const [idx, rowEl] of renderedRows.entries()) {
        const h = typeof rowEl.getBoundingClientRect === 'function' ? Math.ceil(rowEl.getBoundingClientRect().height) : 0;
        if (h > 0 && Math.abs(h - heightIndex.heightOf(idx)) >= 0.5) {
          heightIndex.setHeight(idx, h);
          measuredFlags[idx] = 1;
          updated = true;
        }
      }
      if (updated) {
        innerEl.style.height = `${heightIndex.totalHeight}px`;
      }
    }
  }

  function scheduleRender() {
    if (destroyed || rafId) return;
    if (win && typeof win.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(renderNow);
    } else {
      renderNow();
    }
  }

  function onScroll() {
    if (destroyed) return;
    // Release bottom pin once user manually scrolls away from the bottom
    if (pinToBottomPending) {
      const distanceFromBottom = heightIndex.totalHeight - (container.scrollTop + getViewportHeight());
      if (distanceFromBottom > 48) {
        pinToBottomPending = false;
      }
    }
    scheduleRender();
  }

  function onWindowResize() {
    if (!destroyed) scheduleRender();
  }

  container.addEventListener('scroll', onScroll, { passive: true });
  if (!containerResizeObserver && win) {
    win.addEventListener('resize', onWindowResize, { passive: true });
  }

  /**
   * Replaces the full list of items, preserving measured heights for identical item references.
   * @param {any[]} nextItems
   */
  function setItems(nextItems = []) {
    if (destroyed) return;
    const list = Array.isArray(nextItems) ? nextItems.slice() : [];
    const nextCount = list.length;
    const nextHeights = new Float64Array(nextCount);
    const nextMeasured = new Uint8Array(nextCount);

    for (let i = 0; i < nextCount; i += 1) {
      if (i < currentItems.length && currentItems[i] === list[i] && measuredFlags[i]) {
        nextHeights[i] = heightIndex.heightOf(i);
        nextMeasured[i] = 1;
      } else {
        nextHeights[i] = resolveEstimate(list[i], i);
        nextMeasured[i] = 0;
      }
    }

    currentItems = list;
    measuredFlags = nextMeasured;
    heightIndex.reset(nextHeights);
    clearAllRows();
    renderNow();
  }

  /**
   * Appends new items to the end without invalidating existing measurements or mounted rows.
   * @param {any[]} extra
   */
  function appendItems(extra = []) {
    if (destroyed) return;
    const additions = Array.isArray(extra) ? extra : [];
    if (additions.length === 0) return;

    const prevLen = currentItems.length;
    const extraHeights = new Array(additions.length);
    for (let i = 0; i < additions.length; i += 1) {
      extraHeights[i] = resolveEstimate(additions[i], prevLen + i);
    }

    currentItems = currentItems.concat(additions);
    const nextMeasured = new Uint8Array(currentItems.length);
    nextMeasured.set(measuredFlags, 0);
    measuredFlags = nextMeasured;

    heightIndex.append(extraHeights);
    renderNow();
  }

  /**
   * Scrolls smoothly or instantaneously to the bottom of the timeline.
   * @param {{ behavior?: 'auto' | 'smooth' }} [options]
   */
  function scrollToBottom(options = {}) {
    if (destroyed) return;
    const total = heightIndex.totalHeight;
    innerEl.style.height = `${total}px`;
    const targetTop = Math.max(0, total - getViewportHeight());
    pinToBottomPending = true;

    if (options.behavior === 'smooth' && typeof container.scrollTo === 'function') {
      container.scrollTo({ top: targetTop, behavior: 'smooth' });
    } else {
      container.scrollTop = targetTop;
    }
    renderNow();
  }

  /**
   * Scrolls so that item at `idx` is positioned according to `align`.
   * @param {number} idx
   * @param {{ align?: 'start' | 'center' | 'end' | 'nearest', behavior?: 'auto' | 'smooth' }} [options]
   */
  function scrollToIndex(idx, options = {}) {
    if (destroyed || currentItems.length === 0) return;
    const clampedIdx = Math.max(0, Math.min(Math.floor(Number(idx) || 0), currentItems.length - 1));
    const itemTop = heightIndex.offsetOf(clampedIdx);
    const itemHeight = heightIndex.heightOf(clampedIdx);
    const viewportHeight = getViewportHeight();
    const maxScroll = Math.max(0, heightIndex.totalHeight - viewportHeight);
    const align = options.align || 'start';

    let targetTop = itemTop;
    if (align === 'center') {
      targetTop = itemTop - (viewportHeight - itemHeight) / 2;
    } else if (align === 'end') {
      targetTop = itemTop + itemHeight - viewportHeight;
    } else if (align === 'nearest') {
      const currentTop = container.scrollTop;
      const currentBottom = currentTop + viewportHeight;
      if (itemTop >= currentTop && itemTop + itemHeight <= currentBottom) {
        return;
      }
      targetTop = itemTop < currentTop ? itemTop : itemTop + itemHeight - viewportHeight;
    }

    pinToBottomPending = false;
    const clampedTop = Math.max(0, Math.min(targetTop, maxScroll));
    if (options.behavior === 'smooth' && typeof container.scrollTo === 'function') {
      container.scrollTo({ top: clampedTop, behavior: 'smooth' });
    } else {
      container.scrollTop = clampedTop;
    }
    renderNow();
  }

  /**
   * Tears down observers, listeners, scheduled frames, and mounted DOM nodes.
   */
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    pinToBottomPending = false;

    if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
      rafId = 0;
    }

    container.removeEventListener('scroll', onScroll);
    if (!containerResizeObserver && win) {
      win.removeEventListener('resize', onWindowResize);
    }

    clearAllRows();
    if (rowResizeObserver) rowResizeObserver.disconnect();
    if (containerResizeObserver) containerResizeObserver.disconnect();
    innerEl.remove();
    currentItems = [];
  }

  setItems(items);

  return {
    setItems,
    appendItems,
    scrollToBottom,
    scrollToIndex,
    destroy,
    refresh: renderNow,
    getItemCount: () => currentItems.length,
    getTotalHeight: () => heightIndex.totalHeight,
    getVisibleRange: () => ({ ...lastRange }),
  };
}
