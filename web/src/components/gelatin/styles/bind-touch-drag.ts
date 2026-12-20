import { bindHold } from "@ui-sdk/core";
import { createAtom } from "@xstate/store";

const TOUCH_HOLD = { delay: 250, tolerance: 8 } as const;

export type TouchDragMoved = Readonly<{ x: number; y: number }>;

export type BindTouchDragOptions = Readonly<{
  start: (event: PointerEvent) => void;
  dragging: () => boolean;
  ignore?: (event: PointerEvent) => boolean;
  delay?: number;
  release?: (end: PointerEvent, moved: TouchDragMoved) => void;
}>;

export function bindTouchDrag(el: HTMLElement, options: BindTouchDragOptions) {
  const held = createAtom(false);
  let stopRelease: (() => void) | undefined;
  const watchRelease = (
    press: PointerEvent,
    release: NonNullable<BindTouchDragOptions["release"]>,
  ) => {
    stopRelease?.();
    const view = el.ownerDocument.defaultView;
    if (view === null) {
      return;
    }
    const { pointerId, clientX, clientY } = press;
    const controller = new AbortController();
    const stop = () => {
      controller.abort();
      if (stopRelease === stop) {
        stopRelease = undefined;
      }
    };
    stopRelease = stop;
    view.addEventListener(
      "pointerup",
      (end) => {
        if (end.pointerId !== pointerId) {
          return;
        }
        stop();
        if (!held.get()) {
          release(end, { x: end.clientX - clientX, y: end.clientY - clientY });
        }
      },
      { signal: controller.signal },
    );
    view.addEventListener(
      "pointercancel",
      (end) => {
        if (end.pointerId === pointerId) {
          stop();
        }
      },
      { signal: controller.signal },
    );
  };
  const stopHold = bindHold(el, {
    delay: options.delay ?? TOUCH_HOLD.delay,
    tolerance: TOUCH_HOLD.tolerance,
    keys: [],
    onPress: ({ event, input }) => {
      if (
        input !== "touch" ||
        !(event instanceof PointerEvent) ||
        options.ignore?.(event) === true
      ) {
        return false;
      }
      held.set(false);
      if (options.release !== undefined) {
        watchRelease(event, options.release);
      }
      return true;
    },
    onHold: ({ event }) => {
      if (event instanceof PointerEvent) {
        held.set(true);
        options.start(event);
      }
    },
  });
  const touchmove = (event: TouchEvent) => {
    if ((held.get() || options.dragging()) && event.cancelable) {
      event.preventDefault();
    }
  };
  const detach = () => {
    el.removeEventListener("touchmove", touchmove);
    el.removeEventListener("touchend", lift);
    el.removeEventListener("touchcancel", lift);
  };
  function lift() {
    held.set(false);
  }
  el.addEventListener("touchmove", touchmove, { passive: false });
  el.addEventListener("touchend", lift);
  el.addEventListener("touchcancel", lift);
  return () => {
    stopHold();
    stopRelease?.();
    if (!held.get()) {
      detach();
      return;
    }
    const waiting = held.subscribe((holding) => {
      if (!holding) {
        waiting.unsubscribe();
        detach();
      }
    });
  };
}
