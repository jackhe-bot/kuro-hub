import { createSizeObserver } from "@/components/gelatin/styles/observe-size";
import {
  bindPanel,
  type ChangeDetails,
  createChange,
  createController,
  css,
  definePrimitive,
  openAttrs,
} from "@ui-sdk/core";
import { createAtom } from "@xstate/store";

export type SpoilerOpenChangeReason = "trigger-press" | "focus-reveal" | "imperative";

export type SpoilerChangeOptions = {
  reason?: SpoilerOpenChangeReason;
  event?: Event;
};

export type SpoilerController = {
  isOpen: () => boolean;
  setOpen: (open: boolean, options?: SpoilerChangeOptions) => boolean;
  open: (options?: SpoilerChangeOptions) => boolean;
  close: (options?: SpoilerChangeOptions) => boolean;
  toggle: (options?: SpoilerChangeOptions) => boolean;
  focus: () => void;
};

export type SpoilerOptions = {
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean, details: ChangeDetails<SpoilerOpenChangeReason>) => void;
  onOpenChangeComplete?: (open: boolean) => void;
  disabled?: boolean;
  maxHeight?: number;
  fade?: boolean;
  controller?: SpoilerController;
};

export function createSpoilerController(): SpoilerController {
  return createController<SpoilerController>();
}

const DEFAULT_MAX_HEIGHT = 100;

const FIT_SLACK = 1;

const FADE_LENGTH = 24;

function scrollParentOf(from: Element): Element | null {
  const page = from.ownerDocument;
  const view = page.defaultView ?? globalThis;
  for (let element = from.parentElement; element !== null; element = element.parentElement) {
    const { overflowY } = view.getComputedStyle(element);
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      element.scrollHeight > element.clientHeight
    ) {
      return element;
    }
  }
  return page.scrollingElement;
}

export const spoiler = definePrimitive({
  name: "spoiler",
  options: {
    open: "boolean",
    defaultOpen: "boolean",
    onOpenChange: "callback",
    onOpenChangeComplete: "callback",
    disabled: "boolean",
    maxHeight: "number",
    fade: "boolean",
    controller: "value",
  },
  state: (options: SpoilerOptions) => {
    return {
      open: options.open ?? options.defaultOpen ?? false,
      disabled: options.disabled ?? false,
      maxHeight: options.maxHeight ?? DEFAULT_MAX_HEIGHT,
      fade: options.fade ?? true,
      overflowing: true,
      exiting: false,
    };
  },
  sync: (options) => {
    return {
      disabled: options.disabled ?? false,
      maxHeight: options.maxHeight ?? DEFAULT_MAX_HEIGHT,
      fade: options.fade ?? true,
      ...(options.open === undefined ? {} : { open: options.open }),
    };
  },
  api(context) {
    const { id, store } = context;
    const change = createChange(context);
    const animated = createAtom(false);
    store.subscribe((_liveOnly, _delivered, changed) => {
      if (!changed.includes("open")) {
        return;
      }
      const { open } = store.get();
      animated.set(open);
      store.set({ exiting: !open });
    });
    function setOpen(
      open: boolean,
      { reason = "imperative", event }: SpoilerChangeOptions = {},
    ): boolean {
      if (store.get().open === open) {
        return false;
      }
      return change("open", open, { reason, event });
    }
    return {
      id,
      isOpen: () => {
        return store.get().open;
      },
      setOpen,
      open: (cause?: SpoilerChangeOptions) => {
        return setOpen(true, cause);
      },
      close: (cause?: SpoilerChangeOptions) => {
        return setOpen(false, cause);
      },
      toggle: (cause?: SpoilerChangeOptions) => {
        return setOpen(!store.get().open, cause);
      },
      focus: () => {
        context.element("trigger")?.focus();
      },
      internal: {
        trigger: () => {
          return context.element("trigger");
        },
        opening: (): "mount" | "animate" => {
          return animated.get() ? "animate" : "mount";
        },
        settled: (open: boolean) => {
          animated.set(false);
          context.options().onOpenChangeComplete?.(open);
        },
        exited: () => {
          store.set({ exiting: false });
        },
        measured: (height: number) => {
          store.set({ overflowing: height > store.get().maxHeight + FIT_SLACK });
        },
      },
    };
  },
  slots: (slot) => {
    return {
      root: slot<object, { open: boolean; overflowing: boolean; disabled: boolean }>({
        state: (state) => {
          return { open: state.open, overflowing: state.overflowing, disabled: state.disabled };
        },
        attrs: (state) => {
          return {
            ...openAttrs(state.open),
            "data-overflowing": state.overflowing ? "" : undefined,
            "data-disabled": state.disabled ? "" : undefined,
            style: css({ "--spoiler-max-height": `${state.maxHeight}px` }),
          };
        },
      }),
      trigger: slot<object, { open: boolean; disabled: boolean }>({
        present: (state) => {
          return state.overflowing;
        },
        state: (state) => {
          return { open: state.open, disabled: state.disabled };
        },
        attrs: (state, { id }) => {
          return {
            id: `${id}-trigger`,
            type: "button",
            "aria-expanded": String(state.open),
            "aria-controls": `${id}-panel`,
            "aria-disabled": state.disabled ? "true" : undefined,
            ...openAttrs(state.open),
            "data-disabled": state.disabled ? "" : undefined,
          };
        },
        press({ api, store }, event) {
          if (store.get().disabled) {
            event?.preventDefault();
            return;
          }
          api.toggle({ reason: "trigger-press", event });
        },
      }),
      panel: slot<object, { open: boolean }>({
        state: (state) => {
          return { open: state.open };
        },
        attrs: (state, { id }) => {
          return {
            id: `${id}-panel`,
            ...openAttrs(state.open),
            "data-overflowing": state.overflowing ? "" : undefined,
            "data-fade": state.fade ? "" : undefined,
            "data-rest": !state.open && !state.exiting ? "" : undefined,
          };
        },
        on: {
          focusin(event, { el, api, store }) {
            const { open, overflowing, fade, disabled } = store.get();
            const { target } = event;
            if (open || !overflowing || disabled || el === undefined) {
              return;
            }
            if (!(target instanceof Element) || target === el) {
              return;
            }
            const edge = el.getBoundingClientRect().bottom - (fade ? FADE_LENGTH : 0);
            if (target.getBoundingClientRect().bottom > edge) {
              api.open({ reason: "focus-reveal", event });
            }
          },
        },
        bind(el, { api, store }) {
          const stopPanel = bindPanel(el, {
            size: (panel, height) => {
              panel.style.setProperty("--spoiler-panel-height", height);
            },
            isOpen: () => {
              return store.get().open;
            },
            isExiting: () => {
              return store.get().exiting;
            },
            isFindable: () => {
              return false;
            },
            opening: api.internal.opening,
            reveal: () => {
              api.open();
            },
            trigger: () => {
              return api.internal.trigger();
            },
            subscribe: (listener) => {
              return store.subscribe(listener);
            },
            settled: api.internal.settled,
            exited: api.internal.exited,
          });

          const anchor = createAtom<Readonly<{ scroller: Element; height: number }> | null>(null);
          const stopState = store.subscribe((_liveOnly, _delivered, changed) => {
            if (!changed.includes("open")) {
              return;
            }
            const { open, maxHeight } = store.get();
            anchor.set(null);
            if (open) {
              return;
            }
            const scroller = scrollParentOf(el);
            const scrollerTop =
              scroller === null || scroller === el.ownerDocument.scrollingElement
                ? 0
                : scroller.getBoundingClientRect().top;
            const box = el.getBoundingClientRect();
            if (scroller !== null && box.top < scrollerTop && box.height > maxHeight + FIT_SLACK) {
              anchor.set({ scroller, height: box.height });
            }
          });
          const watch = createSizeObserver(() => {
            const held = anchor.get();
            if (held === null) {
              return;
            }
            const { height } = el.getBoundingClientRect();
            held.scroller.scrollTop += height - held.height;
            anchor.set(
              height <= store.get().maxHeight + FIT_SLACK
                ? null
                : { scroller: held.scroller, height },
            );
          });
          watch.observe(el);
          return () => {
            stopPanel();
            stopState();
            watch.disconnect();
          };
        },
      }),
      body: slot({
        bind(el, { api, store }) {
          const measure = () => {
            api.internal.measured(el.getBoundingClientRect().height);
          };
          measure();
          const watch = createSizeObserver(measure);
          watch.observe(el);
          let cap = store.get().maxHeight;
          const stopState = store.subscribe(() => {
            if (store.get().maxHeight !== cap) {
              cap = store.get().maxHeight;
              measure();
            }
          });
          return () => {
            watch.disconnect();
            stopState();
          };
        },
      }),
    };
  },
  agent: { actions: ["setOpen"], reveals: true },
});
