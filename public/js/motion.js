/**
 * Kuro Hub — Global Reusable Motion & Micro-Interaction Engine
 *
 * Provides:
 * 1. GPU-accelerated spring sliding pill / underline indicator (`attachSlidingIndicator`)
 *    with strict single-row safety, ResizeObserver + MutationObserver tracking,
 *    cross-innerHTML-rerender glide handoff, WeakMap leak-free cleanup, and
 *    `prefers-reduced-motion: reduce` support.
 * 2. Automatic global segmented-control enhancer (`initMotionSystem`) covering:
 *    `.ios-seg`, `.ios-segmented`, `.mg-subtabs`, `.mg-edit-tabs`, `.ac-seg`,
 *    `.ac-settings-tabs`, `.kc-drawer-tabs`, `.kc-modal-tabs`.
 * 3. Theme toggle spin-pop feedback on `#btnThemeToggle` / `#btnTopbarTheme`.
 */

export const DEFAULT_SEGMENTED_SELECTORS = Object.freeze([
  '.ios-seg',
  '.ios-segmented',
  '.mg-subtabs',
  '.mg-edit-tabs',
  '.ac-seg',
  '.ac-settings-tabs',
  '.kc-drawer-tabs',
  '.kc-modal-tabs',
]);

const COMBINED_SEGMENTED_SELECTOR = DEFAULT_SEGMENTED_SELECTORS.join(', ');
const SLIDER_CLASS = 'hn-seg-slider';
const RE_RENDER_HANDOFF_TTL_MS = 650;

/** @type {WeakMap<HTMLElement, { slider: HTMLElement, ro: ResizeObserver | null, mo: MutationObserver | null, rafId: number | null, variant: 'pill' | 'underline', initialized: boolean, signature: string, sync: (opts?: { animate?: boolean }) => void, destroy: () => void }>} */
const trackedContainers = new WeakMap();

/** @type {Set<HTMLElement>} */
const activeContainerSet = new Set();

/** @type {Map<string, { x: number, y: number, w: number, h: number, radius: string, activeKey: string, at: number }>} */
const handoffCache = new Map();

let globalMotionInitialized = false;
let globalBodyObserver = null;
let globalScanRafId = null;
let globalThemeClickBound = false;
let globalHandoffCaptureBound = false;

/**
 * Returns true if the user prefers reduced motion.
 */
export function prefersReducedMotion() {
  try {
    return Boolean(
      typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}

function getDirectTabItems(containerEl) {
  if (!containerEl || !containerEl.children) return [];
  const items = [];
  for (let i = 0; i < containerEl.children.length; i += 1) {
    const child = containerEl.children[i];
    if (!(child instanceof HTMLElement)) continue;
    if (child.classList.contains(SLIDER_CLASS)) continue;
    const tag = child.tagName;
    const role = child.getAttribute('role') || '';
    if (
      tag === 'BUTTON' ||
      tag === 'A' ||
      role === 'tab' ||
      role === 'radio' ||
      child.classList.contains('ios-seg-btn') ||
      child.classList.contains('ac-seg-btn') ||
      child.classList.contains('mg-subtab') ||
      child.classList.contains('mg-edit-tab')
    ) {
      items.push(child);
    }
  }
  return items;
}

function findActiveItem(items) {
  for (const el of items) {
    if (
      el.classList.contains('active') ||
      el.classList.contains('is-active') ||
      el.getAttribute('aria-selected') === 'true' ||
      el.getAttribute('aria-checked') === 'true'
    ) {
      return el;
    }
  }
  return null;
}

function getItemIdentity(el, idx) {
  if (!el) return String(idx);
  return (
    el.id ||
    el.getAttribute('data-tab') ||
    el.getAttribute('data-settings-tab') ||
    el.getAttribute('data-rt') ||
    el.getAttribute('data-right-tab') ||
    el.getAttribute('data-art-tab') ||
    el.getAttribute('data-usage-tab') ||
    el.getAttribute('data-pve-filter') ||
    el.getAttribute('data-kc-dtab') ||
    el.getAttribute('data-kc-mtab') ||
    el.getAttribute('data-subtab') ||
    el.getAttribute('data-edit-tab') ||
    el.getAttribute('data-ledger-tab') ||
    el.getAttribute('data-hours') ||
    (el.textContent || '').trim().slice(0, 32) ||
    String(idx)
  );
}

function buildContainerSignature(containerEl, items) {
  const idPart = containerEl.id || '';
  const ariaPart = containerEl.getAttribute('aria-label') || '';
  const rolePart = containerEl.getAttribute('role') || '';
  const clsPart = Array.from(containerEl.classList)
    .filter((c) => !c.startsWith('hn-'))
    .sort()
    .join('.');
  return `${idPart}|${ariaPart}|${rolePart}|${clsPart}|${items.length}`;
}

function detectVariant(containerEl, opts = {}) {
  if (opts.variant === 'underline' || opts.variant === 'pill') return opts.variant;
  if (containerEl.classList.contains('mg-edit-tabs')) return 'underline';
  return 'pill';
}

function isSingleRowHorizontal(containerEl, items) {
  if (!containerEl || !containerEl.isConnected) return false;
  if (containerEl.clientWidth <= 0 || containerEl.clientHeight <= 0) return false;
  if (items.length < 2) return false;

  const cs = typeof window !== 'undefined' ? window.getComputedStyle(containerEl) : null;
  if (cs) {
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    if (cs.flexDirection && cs.flexDirection.startsWith('column')) return false;
  }

  // Strictly require single-row layout so wrapped multi-line bars never misalign
  if (containerEl.scrollHeight > containerEl.clientHeight + 8) return false;

  const visibleItems = items.filter((el) => el.offsetWidth > 0 && el.offsetHeight > 0);
  if (visibleItems.length < 2) return false;

  const baseTop = visibleItems[0].offsetTop;
  for (let i = 1; i < visibleItems.length; i += 1) {
    if (Math.abs(visibleItems[i].offsetTop - baseTop) > 6) {
      return false;
    }
  }
  return true;
}

function readItemBorderRadius(activeEl, variant) {
  if (variant === 'underline') return '999px';
  try {
    const raw = window.getComputedStyle(activeEl).borderRadius || '';
    if (raw && raw !== '0px') return raw;
  } catch {
    // ignore computed style errors
  }
  return '9px';
}

function recordHandoffSnapshot(containerEl) {
  const items = getDirectTabItems(containerEl);
  if (items.length < 2) return;
  const activeEl = findActiveItem(items);
  if (!activeEl || activeEl.offsetWidth <= 0 || activeEl.offsetHeight <= 0) return;
  const sig = buildContainerSignature(containerEl, items);
  const variant = detectVariant(containerEl);
  handoffCache.set(sig, {
    x: activeEl.offsetLeft,
    y: activeEl.offsetTop,
    w: activeEl.offsetWidth,
    h: activeEl.offsetHeight,
    radius: readItemBorderRadius(activeEl, variant),
    activeKey: getItemIdentity(activeEl, items.indexOf(activeEl)),
    at: performance.now(),
  });
  if (handoffCache.size > 40) {
    const oldestKey = handoffCache.keys().next().value;
    if (oldestKey !== undefined) handoffCache.delete(oldestKey);
  }
}

/**
 * Attaches a GPU-composited spring sliding indicator to a segmented/tab container.
 * Safe to call repeatedly on the same element (idempotent).
 *
 * @param {HTMLElement} containerEl
 * @param {{ variant?: 'pill' | 'underline', animate?: boolean }} [opts]
 * @returns {{ sync: (opts?: { animate?: boolean }) => void, destroy: () => void } | null}
 */
export function attachSlidingIndicator(containerEl, opts = {}) {
  if (!(containerEl instanceof HTMLElement)) return null;
  if (containerEl.id === 'topbarModeSwitch') return null;
  if (containerEl.dataset.noSlider === '1') return null;

  const existing = trackedContainers.get(containerEl);
  if (existing) {
    existing.sync({ animate: opts.animate !== false });
    return { sync: existing.sync, destroy: existing.destroy };
  }

  const initialItems = getDirectTabItems(containerEl);
  if (initialItems.length < 2) return null;

  const variant = detectVariant(containerEl, opts);
  const slider = document.createElement('span');
  slider.className = `${SLIDER_CLASS}${variant === 'underline' ? ' is-underline' : ''} no-anim`;
  slider.setAttribute('aria-hidden', 'true');

  containerEl.insertBefore(slider, containerEl.firstChild);

  const state = {
    slider,
    ro: null,
    mo: null,
    rafId: null,
    variant,
    initialized: false,
    signature: buildContainerSignature(containerEl, initialItems),
    sync: () => {},
    destroy: () => {},
  };

  function disableSliderVisuals() {
    containerEl.classList.remove('hn-has-slider', 'hn-slider-pill', 'hn-slider-underline');
    slider.classList.remove('is-ready');
  }

  function applyGeometry(rect, { animate = true } = {}) {
    const reduced = prefersReducedMotion();
    if (!animate || reduced) {
      slider.classList.add('no-anim');
    } else {
      slider.classList.remove('no-anim');
    }

    if (variant === 'underline') {
      slider.style.transform = `translate3d(${rect.x}px, 0, 0)`;
      slider.style.width = `${rect.w}px`;
      slider.style.height = '2.5px';
    } else {
      slider.style.transform = `translate3d(${rect.x}px, ${rect.y}px, 0)`;
      slider.style.width = `${rect.w}px`;
      slider.style.height = `${rect.h}px`;
      if (rect.radius) slider.style.borderRadius = rect.radius;
    }

    slider.classList.add('is-ready');

    if (!animate && !reduced) {
      void slider.offsetWidth;
      requestAnimationFrame(() => {
        if (slider.isConnected) {
          slider.classList.remove('no-anim');
        }
      });
    }
  }

  function syncNow({ animate = state.initialized } = {}) {
    if (!containerEl.isConnected) {
      state.destroy();
      return;
    }

    const items = getDirectTabItems(containerEl);
    if (!isSingleRowHorizontal(containerEl, items)) {
      disableSliderVisuals();
      return;
    }

    const activeEl = findActiveItem(items);
    if (!activeEl || activeEl.offsetWidth <= 0 || activeEl.offsetHeight <= 0) {
      disableSliderVisuals();
      return;
    }

    // Ensure slider remains first child even if view mutated children around it
    if (slider.parentNode !== containerEl) {
      containerEl.insertBefore(slider, containerEl.firstChild);
    }

    containerEl.classList.add('hn-has-slider');
    containerEl.classList.toggle('hn-slider-underline', variant === 'underline');
    containerEl.classList.toggle('hn-slider-pill', variant === 'pill');

    const sig = buildContainerSignature(containerEl, items);
    state.signature = sig;

    const targetRect = {
      x: activeEl.offsetLeft,
      y: activeEl.offsetTop,
      w: activeEl.offsetWidth,
      h: activeEl.offsetHeight,
      radius: readItemBorderRadius(activeEl, variant),
    };
    const activeKey = getItemIdentity(activeEl, items.indexOf(activeEl));

    // Cross-innerHTML-rerender smooth glide handoff:
    // If the view re-rendered this tabbar after a click within 650ms, start from the previous pill rect
    if (!state.initialized && !prefersReducedMotion()) {
      const prev = handoffCache.get(sig);
      const now = performance.now();
      if (
        prev &&
        now - prev.at <= RE_RENDER_HANDOFF_TTL_MS &&
        (Math.abs(prev.x - targetRect.x) > 1 || Math.abs(prev.w - targetRect.w) > 1) &&
        prev.activeKey !== activeKey
      ) {
        handoffCache.delete(sig);
        applyGeometry(prev, { animate: false });
        void slider.offsetWidth;
        applyGeometry(targetRect, { animate: true });
        state.initialized = true;
        handoffCache.set(sig, { ...targetRect, activeKey, at: now });
        return;
      }
    }

    applyGeometry(targetRect, { animate: Boolean(animate) });
    state.initialized = true;
    handoffCache.set(sig, { ...targetRect, activeKey, at: performance.now() });
  }

  function scheduleSync(syncOpts) {
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
    }
    state.rafId = requestAnimationFrame(() => {
      state.rafId = null;
      syncNow(syncOpts);
    });
  }

  state.sync = (syncOpts = {}) => {
    syncNow({ animate: syncOpts.animate !== undefined ? syncOpts.animate : state.initialized });
  };

  state.destroy = () => {
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    if (state.ro) {
      try {
        state.ro.disconnect();
      } catch {
        // ignore disconnect errors
      }
      state.ro = null;
    }
    if (state.mo) {
      try {
        state.mo.disconnect();
      } catch {
        // ignore disconnect errors
      }
      state.mo = null;
    }
    containerEl.classList.remove('hn-has-slider', 'hn-slider-pill', 'hn-slider-underline');
    if (slider.parentNode) {
      slider.parentNode.removeChild(slider);
    }
    trackedContainers.delete(containerEl);
    activeContainerSet.delete(containerEl);
  };

  // Watch geometry changes (window resize, badge appearing, label count updates)
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => {
      scheduleSync({ animate: state.initialized });
    });
    ro.observe(containerEl);
    for (const item of initialItems) {
      ro.observe(item);
    }
    state.ro = ro;
  }

  // Watch active class / aria-selected / aria-checked / child list updates
  if (typeof MutationObserver === 'function') {
    const mo = new MutationObserver((mutations) => {
      let relevant = false;
      for (const m of mutations) {
        if (m.target === slider) continue;
        if (m.type === 'attributes') {
          relevant = true;
          break;
        }
        if (m.type === 'childList') {
          const addedOnlySlider =
            m.addedNodes.length === 1 && m.addedNodes[0] === slider && m.removedNodes.length === 0;
          if (!addedOnlySlider) {
            relevant = true;
            if (state.ro) {
              for (const item of getDirectTabItems(containerEl)) {
                try {
                  state.ro.observe(item);
                } catch {
                  // ignore
                }
              }
            }
            break;
          }
        }
      }
      if (relevant) {
        scheduleSync({ animate: state.initialized });
      }
    });
    mo.observe(containerEl, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['class', 'aria-selected', 'aria-checked', 'style', 'hidden'],
    });
    state.mo = mo;
  }

  trackedContainers.set(containerEl, state);
  activeContainerSet.add(containerEl);

  // Initial sync immediately + once after next paint so webfont / layout widths settle cleanly
  syncNow({ animate: false });
  requestAnimationFrame(() => {
    if (containerEl.isConnected && trackedContainers.has(containerEl)) {
      syncNow({ animate: false });
    }
  });

  return { sync: state.sync, destroy: state.destroy };
}

/**
 * Detaches and cleans up a sliding indicator from a container element.
 */
export function detachSlidingIndicator(containerEl) {
  const entry = containerEl ? trackedContainers.get(containerEl) : null;
  if (entry) entry.destroy();
}

/**
 * Forces a re-measurement/sync on an already tracked container element.
 */
export function syncSlidingIndicator(containerEl, opts = {}) {
  const entry = containerEl ? trackedContainers.get(containerEl) : null;
  if (entry) {
    entry.sync(opts);
  } else if (containerEl instanceof HTMLElement) {
    attachSlidingIndicator(containerEl, opts);
  }
}

/**
 * Triggers a crisp 380ms rotate-scale pop feedback on the theme toggle button icon.
 * @param {HTMLElement | null} btnEl
 */
export function triggerThemeToggleFeedback(btnEl) {
  if (!(btnEl instanceof HTMLElement) || prefersReducedMotion()) return;
  const target =
    btnEl.querySelector('.theme-toggle-icon') ||
    btnEl.querySelector('svg') ||
    btnEl;

  btnEl.classList.remove('is-theme-switching');
  if (target !== btnEl) target.classList.remove('is-theme-switching');
  void btnEl.offsetWidth;

  btnEl.classList.add('is-theme-switching');
  if (target !== btnEl) target.classList.add('is-theme-switching');

  let cleared = false;
  const cleanup = () => {
    if (cleared) return;
    cleared = true;
    btnEl.classList.remove('is-theme-switching');
    if (target !== btnEl) target.classList.remove('is-theme-switching');
  };
  target.addEventListener('animationend', cleanup, { once: true });
  setTimeout(cleanup, 420);
}

function scanAndEnhanceSegmentedControls(rootEl = document) {
  // Prune any detached containers first so memory never leaks
  for (const el of Array.from(activeContainerSet)) {
    if (!el.isConnected) {
      const entry = trackedContainers.get(el);
      if (entry) entry.destroy();
      else activeContainerSet.delete(el);
    }
  }

  if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return;
  const candidates = rootEl.querySelectorAll(COMBINED_SEGMENTED_SELECTOR);
  for (let i = 0; i < candidates.length; i += 1) {
    const el = candidates[i];
    if (!(el instanceof HTMLElement)) continue;
    if (trackedContainers.has(el)) continue;
    if (getDirectTabItems(el).length >= 2) {
      attachSlidingIndicator(el);
    }
  }
}

function scheduleGlobalScan() {
  if (globalScanRafId !== null) return;
  globalScanRafId = requestAnimationFrame(() => {
    globalScanRafId = null;
    scanAndEnhanceSegmentedControls(document);
  });
}

/**
 * Initializes the global Apple Liquid Glass Motion & Micro-Interaction Engine once.
 * Safe to call multiple times (idempotent).
 */
export function initMotionSystem(root = document) {
  if (typeof document === 'undefined') return null;

  scanAndEnhanceSegmentedControls(root);

  if (globalMotionInitialized) {
    return {
      rescan: () => scanAndEnhanceSegmentedControls(root),
      attachSlidingIndicator,
      detachSlidingIndicator,
      syncSlidingIndicator,
      triggerThemeToggleFeedback,
    };
  }
  globalMotionInitialized = true;

  // Capture-phase pointerdown + click snapshot for seamless innerHTML re-render pill handoff
  if (!globalHandoffCaptureBound) {
    globalHandoffCaptureBound = true;
    const captureHandoff = (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const segContainer = target.closest(COMBINED_SEGMENTED_SELECTOR);
      if (segContainer instanceof HTMLElement) {
        recordHandoffSnapshot(segContainer);
      }
    };
    document.addEventListener('pointerdown', captureHandoff, true);
    document.addEventListener('click', captureHandoff, true);
  }

  // Theme toggle spin feedback (supports #btnThemeToggle, #btnTopbarTheme, .theme-toggle-btn)
  if (!globalThemeClickBound) {
    globalThemeClickBound = true;
    document.addEventListener('click', (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const themeBtn = target.closest('#btnThemeToggle, #btnTopbarTheme, .theme-toggle-btn');
      if (themeBtn instanceof HTMLElement) {
        triggerThemeToggleFeedback(themeBtn);
      }
    });
  }

  // Lightweight MutationObserver for dynamically rendered views, modals, drawers & plugin panels
  if (typeof MutationObserver === 'function' && document.body) {
    globalBodyObserver = new MutationObserver((mutations) => {
      let shouldScan = false;
      for (const m of mutations) {
        if (m.type !== 'childList') continue;
        for (let i = 0; i < m.addedNodes.length; i += 1) {
          const n = m.addedNodes[i];
          if (!(n instanceof HTMLElement)) continue;
          if (n.classList.contains(SLIDER_CLASS)) continue;
          if (n.matches(COMBINED_SEGMENTED_SELECTOR) || n.querySelector(COMBINED_SEGMENTED_SELECTOR)) {
            shouldScan = true;
            break;
          }
        }
        if (shouldScan) break;
        if (m.removedNodes.length > 0 && activeContainerSet.size > 0) {
          for (let i = 0; i < m.removedNodes.length; i += 1) {
            const n = m.removedNodes[i];
            if (n instanceof HTMLElement && !n.classList.contains(SLIDER_CLASS)) {
              shouldScan = true;
              break;
            }
          }
        }
        if (shouldScan) break;
      }
      if (shouldScan) {
        scheduleGlobalScan();
      }
    });

    globalBodyObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
  }

  return {
    rescan: () => scanAndEnhanceSegmentedControls(root),
    attachSlidingIndicator,
    detachSlidingIndicator,
    syncSlidingIndicator,
    triggerThemeToggleFeedback,
  };
}
