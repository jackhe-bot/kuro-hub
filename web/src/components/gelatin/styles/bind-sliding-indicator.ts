import { isFocusFromKeyboard } from "@ui-sdk/core";
import { clamp } from "@ui-sdk/core/number";
import { createAtom } from "@xstate/store";
import { animate, cancelFrame, frame, motionValue, type MotionValue } from "motion";

import { readMotionTokens, spring } from "./motion-tokens";
import { observeDom } from "./observe-dom";
import { createSizeObserver, observeSize } from "./observe-size";

export type SlidingIndicatorTrack = "hover" | `data-${string}`;

export type SlidingIndicatorOptions = Readonly<{
  item: string;
  pill: string;
  track?: SlidingIndicatorTrack;
  motion?: "css" | "glide";
  keyJump?: boolean;
  copy?: string;
}>;

export function bindSlidingIndicator(
  group: HTMLElement,
  {
    item,
    pill,
    track = "data-checked",
    motion = "css",
    copy,
    keyJump = false,
  }: SlidingIndicatorOptions,
) {
  if (motion === "css") {
    return bindCssIndicator(group, pill, `${item}[${track}]`, track, keyJump);
  }
  const mark = group.querySelector<HTMLElement>(pill);
  if (mark === null) {
    return undefined;
  }
  const glide = createGlide(group, mark, item, copy);
  const stopSource =
    track === "hover"
      ? bindHoverSource(group, mark, glide)
      : bindAttributeSource(group, item, track, glide);
  return () => {
    stopSource();
    glide.stop();
  };
}

function bindCssIndicator(
  group: HTMLElement,
  pill: string,
  active: string,
  track: string,
  keyJump: boolean,
) {
  let still = 0;
  const keyboard = createAtom(false);
  const hold = (mark: HTMLElement) => {
    mark.setAttribute("data-activation-direction", "none");
    cancelAnimationFrame(still);
    still = requestAnimationFrame(() => {
      mark.removeAttribute("data-activation-direction");
    });
  };
  const place = () => {
    const item = group.querySelector<HTMLElement>(active);
    const mark = group.querySelector<HTMLElement>(pill);
    if (mark === null) {
      return;
    }
    if (item === null) {
      mark.setAttribute("data-hidden", "");
      return;
    }
    if (mark.hasAttribute("data-hidden") || keyboard.get()) {
      hold(mark);
    }
    const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = item;
    mark.removeAttribute("data-hidden");
    group.style.setProperty("--indicator-left", `${String(offsetLeft)}px`);
    group.style.setProperty("--indicator-top", `${String(offsetTop)}px`);
    group.style.setProperty("--indicator-width", `${String(offsetWidth)}px`);
    group.style.setProperty("--indicator-height", `${String(offsetHeight)}px`);
  };
  const first = group.querySelector<HTMLElement>(pill);
  if (first !== null) {
    hold(first);
  }
  place();
  const stopMutations = observeDom(group, { attributes: [track], subtree: true }, place);
  const stopResizes = observeSize(group, place);
  const controller = new AbortController();
  if (keyJump) {
    group.ownerDocument.addEventListener(
      "keydown",
      () => {
        keyboard.set(true);
      },
      { capture: true, signal: controller.signal },
    );
    group.addEventListener(
      "pointermove",
      () => {
        keyboard.set(false);
      },
      { passive: true, signal: controller.signal },
    );
  }
  return () => {
    cancelAnimationFrame(still);
    controller.abort();
    stopMutations();
    stopResizes();
  };
}

type Point = Readonly<{ x: number; y: number }>;

export type Glide = Readonly<{
  show: (item: HTMLElement | null, instant: boolean) => void;
  origin: (point: Readonly<{ x: number; y: number }> | null) => void;
  itemOf: (target: EventTarget | null) => HTMLElement | null;
}>;

const LEAVE_GRACE = 100;

const DISABLED = ":disabled, [data-disabled], [aria-disabled=true]";

function usable(found: HTMLElement | null) {
  return found?.matches(DISABLED) === true ? null : found;
}

function pointOf(event: PointerEvent) {
  return { x: event.clientX, y: event.clientY };
}

export function bindHoverSource(
  group: HTMLElement,
  pill: HTMLElement,
  glide: Glide,
  leaveGrace = LEAVE_GRACE,
) {
  const pointerItem = createAtom<HTMLElement | null>(null);
  const touchItem = createAtom<HTMLElement | null>(null);
  const focusItem = createAtom<HTMLElement | null>(null);
  let leaving: ReturnType<typeof setTimeout> | undefined;
  const stay = () => {
    clearTimeout(leaving);
    leaving = undefined;
  };
  const update = (instant: boolean) => {
    glide.show(pointerItem.get() ?? touchItem.get() ?? focusItem.get(), instant);
  };
  const onEnter = (event: PointerEvent) => {
    if (event.pointerType === "mouse" && leaving === undefined) {
      glide.origin(pointOf(event));
    }
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") {
      return;
    }
    stay();
    const found = glide.itemOf(event.target);
    if (found === null) {
      return;
    }
    const next = usable(found);
    if (next !== pointerItem.get()) {
      pointerItem.set(next);
      update(false);
    }
  };
  const release = () => {
    pill.removeAttribute("data-pressed");
  };
  const onLeave = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") {
      return;
    }
    release();
    stay();
    leaving = setTimeout(() => {
      leaving = undefined;
      glide.origin(pointOf(event));
      pointerItem.set(null);
      update(false);
    }, leaveGrace);
  };
  const onDown = (event: PointerEvent) => {
    const found = usable(glide.itemOf(event.target));
    if (found === null || event.button !== 0) {
      return;
    }
    if (event.pointerType !== "mouse") {
      glide.origin(pointOf(event));
      touchItem.set(found);
      update(true);
    }
    pill.setAttribute("data-pressed", "");
  };
  const onUp = (event: PointerEvent) => {
    release();
    if (event.pointerType !== "mouse" && touchItem.get() !== null) {
      touchItem.set(null);
      update(false);
    }
  };
  const onFocusIn = (event: FocusEvent) => {
    focusItem.set(isFocusFromKeyboard() ? usable(glide.itemOf(event.target)) : null);
    if (focusItem.get() !== null && pointerItem.get() === null) {
      glide.origin(null);
    }
    update(true);
  };
  const onFocusOut = (event: FocusEvent) => {
    if (!(event.relatedTarget instanceof Node && group.contains(event.relatedTarget))) {
      focusItem.set(null);
      update(false);
    }
  };
  group.addEventListener("pointerenter", onEnter);
  group.addEventListener("pointermove", onMove, { passive: true });
  group.addEventListener("pointerleave", onLeave);
  group.addEventListener("pointerdown", onDown);
  group.addEventListener("pointerup", onUp);
  group.addEventListener("pointercancel", onUp);
  group.addEventListener("focusin", onFocusIn);
  group.addEventListener("focusout", onFocusOut);
  return () => {
    stay();
    group.removeEventListener("pointerenter", onEnter);
    group.removeEventListener("pointermove", onMove);
    group.removeEventListener("pointerleave", onLeave);
    group.removeEventListener("pointerdown", onDown);
    group.removeEventListener("pointerup", onUp);
    group.removeEventListener("pointercancel", onUp);
    group.removeEventListener("focusin", onFocusIn);
    group.removeEventListener("focusout", onFocusOut);
  };
}

export function bindAttributeSource(
  group: HTMLElement,
  selector: string,
  track: string,
  glide: Glide,
) {
  const active = `${selector}[${track}]`;
  let keyboard = false;
  const place = () => {
    let found: HTMLElement | null = null;
    for (const item of group.querySelectorAll<HTMLElement>(active)) {
      if (glide.itemOf(item) === item) {
        found = item;
        break;
      }
    }
    glide.show(found, keyboard);
  };
  const doc = group.ownerDocument;
  const onKey = () => {
    keyboard = true;
    glide.origin(null);
  };
  const onPointer = (event: PointerEvent) => {
    keyboard = false;
    if (event.type === "pointerenter") {
      glide.origin({ x: event.clientX, y: event.clientY });
    }
  };
  doc.addEventListener("keydown", onKey, true);
  group.addEventListener("pointermove", onPointer, { passive: true });
  group.addEventListener("pointerenter", onPointer);
  place();
  const stopMutations = observeDom(group, { attributes: [track], subtree: true }, place);
  return () => {
    stopMutations();
    doc.removeEventListener("keydown", onKey, true);
    group.removeEventListener("pointermove", onPointer);
    group.removeEventListener("pointerenter", onPointer);
  };
}

type Box = { left: number; top: number; right: number; bottom: number; radius: string };

const EDGES = ["left", "top", "right", "bottom"] as const;
type Edge = (typeof EDGES)[number];

const LEAD = spring("pillLead");
const TRAIL = spring("pillTrail");

const SQUASH = 1 / 40;
const SQUASH_MAX = 2;

const BLEED = 8;

const GROW = 0.92;

function createGlide(
  group: HTMLElement,
  pill: HTMLElement,
  selector: string,
  copyClass: string | undefined,
): Glide & { stop: () => void } {
  const exitMs = readMotionTokens(pill).popupExit * 1000;
  const boxes = new Map<HTMLElement, Box>();
  const size = { width: 0, height: 0 };
  const current = createAtom<HTMLElement | null>(null);
  const hiddenAt = createAtom(Number.NEGATIVE_INFINITY);
  const radius = createAtom("0px");
  const point = createAtom<Point | null>(null);
  const queuedMove = createAtom<Readonly<{ box: Box; how: "glide" | "grow" | "shrink" }> | null>(
    null,
  );
  const queuedPoint = createAtom<Point | null>(null);
  const values: Record<Edge, MotionValue<number>> = {
    left: motionValue(0),
    top: motionValue(0),
    right: motionValue(0),
    bottom: motionValue(0),
  };
  const copy = copyClass === undefined ? null : createCopy(group, pill, selector, copyClass);
  const layers = copy === null ? [pill] : [pill, copy.layer];
  for (const layer of layers) {
    layer.style.inset = `${String(-BLEED)}px`;
  }

  const own = (node: Node) => copy === null || !copy.layer.contains(node);
  const items = () => [...group.querySelectorAll<HTMLElement>(selector)].filter(own);
  const itemOf = (target: EventTarget | null) => {
    const found = target instanceof Element ? target.closest<HTMLElement>(selector) : null;
    return found !== null && group.contains(found) && own(found) ? found : null;
  };

  const measure = () => {
    boxes.clear();
    size.width = group.clientWidth;
    size.height = group.clientHeight;
    for (const item of items()) {
      let x = 0;
      let y = 0;
      let node: HTMLElement | null = item;
      while (node !== null && node !== group) {
        x += node.offsetLeft;
        y += node.offsetTop;
        node = node.offsetParent instanceof HTMLElement ? node.offsetParent : null;
      }
      boxes.set(item, {
        left: x,
        top: y,
        right: x + item.offsetWidth,
        bottom: y + item.offsetHeight,
        radius: getComputedStyle(item).borderRadius,
      });
    }
  };

  const draw = () => {
    let left = values.left.get();
    let top = values.top.get();
    let right = values.right.get();
    let bottom = values.bottom.get();
    const under = current.get();
    const target = under === null ? undefined : boxes.get(under);
    if (target !== undefined) {
      const across = Math.min(
        SQUASH_MAX,
        Math.max(0, right - left - (target.right - target.left)) * SQUASH,
      );
      const along = Math.min(
        SQUASH_MAX,
        Math.max(0, bottom - top - (target.bottom - target.top)) * SQUASH,
      );
      top += across / 2;
      bottom -= across / 2;
      left += along / 2;
      right -= along / 2;
    }
    const clip = `inset(${String(top + BLEED)}px ${String(size.width - right + BLEED)}px ${String(size.height - bottom + BLEED)}px ${String(left + BLEED)}px round ${radius.get()})`;
    for (const layer of layers) {
      layer.style.clipPath = clip;
    }
  };

  const shrunk = (box: Box): Box => {
    const at = point.get();
    const x = at === null ? (box.left + box.right) / 2 : clamp(at.x, box.left, box.right);
    const y = at === null ? (box.top + box.bottom) / 2 : clamp(at.y, box.top, box.bottom);
    return {
      left: x + (box.left - x) * GROW,
      right: x + (box.right - x) * GROW,
      top: y + (box.top - y) * GROW,
      bottom: y + (box.bottom - y) * GROW,
      radius: box.radius,
    };
  };
  const schedule = () => {
    frame.render(draw);
  };
  for (const edge of EDGES) {
    values[edge].on("change", schedule);
  }

  const startMove = () => {
    const move = queuedMove.get();
    queuedMove.set(null);
    if (move === null) {
      return;
    }
    const { box, how } = move;
    if (how === "grow" || how === "shrink") {
      const small = shrunk(box);
      for (const edge of EDGES) {
        if (how === "grow") {
          values[edge].jump(small[edge]);
        }
        animate(values[edge], how === "grow" ? box[edge] : small[edge], LEAD);
      }
      return;
    }
    const dx = box.left + box.right - (values.left.get() + values.right.get());
    const dy = box.top + box.bottom - (values.top.get() + values.bottom.get());
    const lead: Record<Edge, boolean> = {
      left: dx <= 0,
      right: dx >= 0,
      top: dy <= 0,
      bottom: dy >= 0,
    };
    for (const edge of EDGES) {
      animate(values[edge], box[edge], lead[edge] ? LEAD : TRAIL);
    }
  };

  const moveTo = (box: Box, how: "instant" | "glide" | "grow" | "shrink") => {
    radius.set(box.radius);
    cancelFrame(startMove);
    queuedMove.set(null);
    if (how === "instant") {
      for (const edge of EDGES) {
        values[edge].jump(box[edge]);
      }
      draw();
      return;
    }
    queuedMove.set({ box, how });
    frame.update(startMove);
  };

  const setHidden = (hidden: boolean) => {
    for (const layer of layers) {
      layer.toggleAttribute("data-hidden", hidden);
    }
  };

  const show: Glide["show"] = (item, instant) => {
    if (item === null) {
      const leaving = current.get();
      if (leaving !== null) {
        const last = boxes.get(leaving);
        current.set(null);
        hiddenAt.set(performance.now());
        setHidden(true);
        pill.removeAttribute("data-pressed");
        if (last !== undefined && !instant) {
          moveTo(last, "shrink");
        }
      }
      return;
    }
    if (boxes.size === 0) {
      measure();
    }
    const box = boxes.get(item);
    if (box === undefined) {
      return;
    }
    box.radius = getComputedStyle(item).borderRadius;
    const returning = current.get() === null;
    const gone = returning && performance.now() - hiddenAt.get() > exitMs;
    current.set(item);
    if (instant) {
      moveTo(box, "instant");
    } else if (gone) {
      moveTo(box, "grow");
    } else {
      moveTo(box, "glide");
    }
    if (returning) {
      setHidden(false);
    }
  };

  const readOrigin = () => {
    const at = queuedPoint.get();
    if (at === null) {
      return;
    }
    const rect = group.getBoundingClientRect();
    point.set({ x: at.x - rect.left - group.clientLeft, y: at.y - rect.top - group.clientTop });
    schedule();
  };
  const origin: Glide["origin"] = (at) => {
    cancelFrame(readOrigin);
    queuedPoint.set(at);
    if (at === null) {
      point.set(null);
      schedule();
      return;
    }
    frame.read(readOrigin);
  };

  const sizes = createSizeObserver(() => {
    measure();
    const under = current.get();
    if (under !== null) {
      const box = boxes.get(under);
      if (box === undefined) {
        show(null, true);
      } else {
        moveTo(box, "instant");
      }
    }
  });
  const watch = () => {
    sizes.disconnect();
    sizes.observe(group);
    for (const item of items()) {
      sizes.observe(item);
    }
  };
  watch();
  const stopChildren = observeDom(group, { children: true, subtree: true }, (records) => {
    if (records.some((record) => own(record.target))) {
      watch();
    }
  });

  return {
    show,
    origin,
    itemOf,
    stop: () => {
      for (const step of [startMove, draw, readOrigin]) {
        cancelFrame(step);
      }
      for (const edge of EDGES) {
        values[edge].destroy();
      }
      stopChildren();
      sizes.disconnect();
      copy?.stop();
    },
  };
}

const OVER = "data-indicator-over";

function createCopy(group: HTMLElement, pill: HTMLElement, selector: string, className: string) {
  const layer = group.ownerDocument.createElement(
    group.tagName === "UL" || group.tagName === "OL" ? "li" : "div",
  );
  layer.className = className;
  layer.setAttribute("data-slot", "sliding-indicator-copy");
  layer.setAttribute("aria-hidden", "true");
  layer.setAttribute("data-hidden", "");
  layer.inert = true;
  group.append(layer);
  let twins = new WeakMap<Element, Element>();
  const pair = (real: Element, copy: Element) => {
    twins.set(real, copy);
    const copies = copy.children;
    for (const [index, child] of [...real.children].entries()) {
      const twin = copies[index];
      if (twin !== undefined) {
        pair(child, twin);
      }
    }
  };
  const build = () => {
    const root = group.cloneNode(false);
    if (!(root instanceof HTMLElement)) {
      return;
    }
    root.removeAttribute("id");
    root.removeAttribute("data-slot");
    root.style.cssText = `${root.style.cssText};margin:${String(BLEED)}px;border-width:0;width:calc(100% - ${String(2 * BLEED)}px);height:calc(100% - ${String(2 * BLEED)}px);max-width:none`;
    twins = new WeakMap();
    for (const child of group.children) {
      if (child !== layer && child !== pill) {
        const copy = child.cloneNode(true);
        if (copy instanceof Element) {
          root.append(copy);
          pair(child, copy);
        }
      }
    }
    for (const node of root.querySelectorAll("[id]")) {
      node.removeAttribute("id");
    }
    for (const item of root.querySelectorAll(selector)) {
      item.setAttribute(OVER, "");
    }
    layer.replaceChildren(root);
  };
  build();
  const changes = new MutationObserver((records) => {
    for (const record of records) {
      const { target, attributeName } = record;
      if (layer.contains(target) || target === pill) {
        continue;
      }
      if (record.type !== "attributes") {
        frame.render(build);
        continue;
      }
      const twin = target instanceof Element ? twins.get(target) : undefined;
      if (
        !(target instanceof Element) ||
        twin === undefined ||
        attributeName === null ||
        attributeName === "id"
      ) {
        continue;
      }
      const value = target.getAttribute(attributeName);
      if (value === null) {
        twin.removeAttribute(attributeName);
      } else {
        twin.setAttribute(attributeName, value);
      }
    }
  });
  changes.observe(group, { childList: true, characterData: true, subtree: true, attributes: true });
  return {
    layer,
    stop: () => {
      cancelFrame(build);
      changes.disconnect();
      layer.remove();
    },
  };
}
