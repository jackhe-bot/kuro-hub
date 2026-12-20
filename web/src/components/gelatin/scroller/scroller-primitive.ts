import { observeDom } from "@/components/gelatin/styles/observe-dom";
import { createSizeObserver } from "@/components/gelatin/styles/observe-size";
import { bindDrag, definePrimitive, dragThreshold, isRTL } from "@ui-sdk/core";

export type ScrollerSide = "start" | "end";

export type ScrollerOptions = {
  scrollAmount?: number;
  dragScroll?: boolean;
  disabled?: boolean;
};

const PAGE_SHARE = 0.8;

const EDGE_CLEARANCE = 56;
const EDGE_SHARE = 0.33;

const SELECTED_ITEM =
  '[aria-selected="true"], [aria-pressed="true"], [aria-current]:not([aria-current="false"])';

const INTERACTIVE_ITEM =
  'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"]), [role="tab"], [role="radio"], [role="option"]';

function viewportOf(row: HTMLElement | undefined): HTMLElement | null {
  return row?.closest<HTMLElement>('[data-slot="scroll-area-viewport"]') ?? null;
}

function revealNow(viewport: HTMLElement, item: Element, behavior: ScrollBehavior) {
  const box = viewport.getBoundingClientRect();
  const rect = item.getBoundingClientRect();
  if (rect.width >= box.width) {
    const left = isRTL(viewport) ? rect.right - box.right : rect.left - box.left;
    viewport.scrollBy({ left, behavior });
    return;
  }
  const room = Math.min(EDGE_CLEARANCE, box.width * EDGE_SHARE, (box.width - rect.width) / 2);
  const before = rect.left - (box.left + room);
  const after = rect.right - (box.right - room);
  const delta = before < 0 ? before : Math.max(after, 0);
  if (delta !== 0) {
    viewport.scrollBy({ left: delta, behavior });
  }
}

function revealSoon(viewport: HTMLElement, item: Element) {
  requestAnimationFrame(() => {
    revealNow(viewport, item, "smooth");
  });
}

export const scroller = definePrimitive({
  name: "scroller",
  options: { scrollAmount: "number", dragScroll: "boolean", disabled: "boolean" },
  state: (options: ScrollerOptions) => {
    return {
      scrollAmount: options.scrollAmount ?? 0,
      dragScroll: options.dragScroll ?? false,
      disabled: options.disabled ?? false,
    };
  },
  sync: (options) => {
    return {
      scrollAmount: options.scrollAmount ?? 0,
      dragScroll: options.dragScroll ?? false,
      disabled: options.disabled ?? false,
    };
  },
  api(context) {
    const { store } = context;
    let revealed = false;
    let stopDrag: (() => void) | undefined;
    context.onDestroy(() => {
      stopDrag?.();
    });
    return {
      page(side: ScrollerSide) {
        const viewport = viewportOf(context.element("row"));
        if (viewport === null) {
          return;
        }
        const towardsEnd = side === "end" ? 1 : -1;
        const { scrollAmount } = store.get();
        const amount = scrollAmount > 0 ? scrollAmount : viewport.clientWidth * PAGE_SHARE;
        viewport.scrollBy({
          left: amount * towardsEnd * (isRTL(viewport) ? -1 : 1),
          behavior: "smooth",
        });
      },
      internal: {
        markRevealed() {
          revealed = true;
          requestAnimationFrame(() => {
            revealed = false;
          });
        },
        takeRevealed() {
          const was = revealed;
          revealed = false;
          return was;
        },
        drag(row: HTMLElement, viewport: HTMLElement, event: PointerEvent) {
          stopDrag?.();
          const startX = event.clientX;
          const startLeft = viewport.scrollLeft;
          stopDrag = bindDrag(viewport, event, {
            threshold: dragThreshold,
            onStart: () => {
              row.setAttribute("data-dragging", "");
            },
            onMove: ({ x }) => {
              viewport.scrollLeft = startLeft - (x - startX);
            },
            onEnd: () => {
              row.removeAttribute("data-dragging");
              stopDrag = undefined;
            },
          });
        },
      },
    };
  },
  slots: (slot) => {
    return {
      root: slot({}),
      row: slot<object, { dragScroll: boolean }>({
        present: (state) => {
          return !state.disabled;
        },
        state: (state) => {
          return { dragScroll: state.dragScroll };
        },
        attrs: (state) => {
          return { "data-drag-scroll": state.dragScroll ? "" : undefined };
        },
        on: {
          click(event, { el, api }) {
            const viewport = viewportOf(el);
            const item =
              event.target instanceof Element ? event.target.closest(INTERACTIVE_ITEM) : null;
            if (viewport === null || item === null || el === undefined || !el.contains(item)) {
              return;
            }
            revealSoon(viewport, item);
            api.internal.markRevealed();
          },
          focusin(event, { el }) {
            const viewport = viewportOf(el);
            const { target } = event;
            if (
              viewport !== null &&
              target instanceof Element &&
              target.matches(":focus-visible")
            ) {
              revealSoon(viewport, target);
            }
          },
          pointerdown(event, { el, api, store }) {
            const viewport = viewportOf(el);
            if (
              !store.get().dragScroll ||
              event.pointerType !== "mouse" ||
              event.button !== 0 ||
              viewport === null ||
              el === undefined
            ) {
              return;
            }
            api.internal.drag(el, viewport, event);
          },
          dragstart(event, { store }) {
            if (store.get().dragScroll) {
              event.preventDefault();
            }
          },
        },
        bind(el, { api }) {
          const viewport = viewportOf(el);
          if (viewport === null) {
            return undefined;
          }
          let placed = viewport.scrollLeft;
          const place = () => {
            if (viewport.scrollLeft !== placed) {
              return;
            }
            const selected = el.querySelector(SELECTED_ITEM);
            viewport.scrollLeft = 0;
            if (selected !== null) {
              revealNow(viewport, selected, "instant");
            }
            placed = viewport.scrollLeft;
          };
          place();
          el.dataset.placed = "";
          const sizes = createSizeObserver(place);
          sizes.observe(viewport);
          sizes.observe(el);
          const stopSelection = observeDom(
            el,
            { attributes: ["aria-selected", "aria-pressed", "aria-current"], subtree: true },
            (records) => {
              const record = records.find((entry) => {
                return entry.target instanceof Element && entry.target.matches(SELECTED_ITEM);
              });
              if (record?.target instanceof Element && !api.internal.takeRevealed()) {
                revealSoon(viewport, record.target);
              }
            },
          );
          return () => {
            delete el.dataset.placed;
            sizes.disconnect();
            stopSelection();
          };
        },
      }),
      previous: slot({
        present: (state) => {
          return !state.disabled;
        },
        attrs: () => {
          return { "data-side": "start" };
        },
        on: {
          mousedown(event) {
            event.preventDefault();
          },
          click(_event, { api }) {
            api.page("start");
          },
        },
      }),
      label: slot({}),
      next: slot({
        present: (state) => {
          return !state.disabled;
        },
        attrs: () => {
          return { "data-side": "end" };
        },
        on: {
          mousedown(event) {
            event.preventDefault();
          },
          click(_event, { api }) {
            api.page("end");
          },
        },
      }),
    };
  },
  agent: { actions: ["page"] },
});
