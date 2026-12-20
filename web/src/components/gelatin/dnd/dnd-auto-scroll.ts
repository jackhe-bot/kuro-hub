import type { DndScrollFeel } from "./dnd-feel";
import { type DndPoint, type DndRect, fromDomRect, rectOf } from "./dnd-geometry";

export type ScrollIntent = Readonly<{
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
}>;

export const NO_INTENT: ScrollIntent = { left: false, right: false, up: false, down: false };

export function nextIntent(intent: ScrollIntent, previous: DndPoint, next: DndPoint): ScrollIntent {
  return {
    left: intent.left || next.x < previous.x,
    right: intent.right || next.x > previous.x,
    up: intent.up || next.y < previous.y,
    down: intent.down || next.y > previous.y,
  };
}

function isDocumentScroller(el: Element) {
  return el === el.ownerDocument.scrollingElement;
}

export function scrollableAncestors(
  el: Element,
  known?: Map<Element, number>,
): Element[] {
  const found: Element[] = [];
  const doc = el.ownerDocument;
  let node: Element | null = el;
  while (node !== null && node !== doc.body && node !== doc.documentElement) {
    let kind = known?.get(node);
    if (kind === undefined) {
      const style = getComputedStyle(node);
      kind =
        (/auto|scroll|overlay/u.test(style.overflow + style.overflowX + style.overflowY) ? 1 : 0) |
        (style.position === "fixed" ? 2 : 0);
      known?.set(node, kind);
    }
    if ((kind & 1) !== 0) {
      found.push(node);
    }
    if ((kind & 2) !== 0) {
      return found;
    }
    node = node.parentElement;
  }
  if (doc.scrollingElement !== null) {
    found.push(doc.scrollingElement);
  }
  return found;
}

function scrollerRect(el: Element): DndRect {
  if (isDocumentScroller(el)) {
    const view = el.ownerDocument.defaultView;
    return rectOf(0, 0, view?.innerWidth ?? 0, view?.innerHeight ?? 0);
  }
  return fromDomRect(el.getBoundingClientRect());
}

export type ScrollPlan = Readonly<{ el: Element; x: number; y: number }>;

const CROSS_SLACK = 10;

function axisSpeed(
  point: number,
  start: number,
  end: number,
  zone: number,
  acceleration: number,
  can: Readonly<{ back: boolean; forward: boolean }>,
) {
  if (can.back && point <= start + zone) {
    return -acceleration * Math.abs((start + zone - point) / zone);
  }
  if (can.forward && point >= end - zone) {
    return acceleration * Math.abs((end - zone - point) / zone);
  }
  return 0;
}

export function planScroll(
  scrollers: readonly Element[],
  point: DndPoint,
  intent: ScrollIntent,
  scroll: DndScrollFeel,
  reach?: ReadonlyMap<Element, ScrollReach>,
): ScrollPlan | null {
  const ordered = scroll.order === "inner" ? scrollers : scrollers.toReversed();
  for (const el of ordered) {
    const rect = scrollerRect(el);
    const page = isDocumentScroller(el);
    const width = page ? rect.width : el.clientWidth;
    const height = page ? rect.height : el.clientHeight;
    const inner = scroll.order === "inner";
    const acrossX =
      !inner || (point.x >= rect.left - CROSS_SLACK && point.x <= rect.right + CROSS_SLACK);
    const acrossY =
      !inner || (point.y >= rect.top - CROSS_SLACK && point.y <= rect.bottom + CROSS_SLACK);
    const y = acrossX
      ? axisSpeed(
          point.y,
          rect.top,
          rect.bottom,
          rect.height * scroll.threshold,
          scroll.acceleration,
          {
            back: intent.up && el.scrollTop > 0,
            forward:
              intent.down &&
              el.scrollTop <
                Math.min(el.scrollHeight - height, reach?.get(el)?.y ?? Infinity) - 0.5,
          },
        )
      : 0;
    const x = acrossY
      ? axisSpeed(
          point.x,
          rect.left,
          rect.right,
          rect.width * scroll.threshold,
          scroll.acceleration,
          {
            ...sideways(el, width, intent, reach?.get(el)),
          },
        )
      : 0;
    if (x !== 0 || y !== 0) {
      return { el, x, y };
    }
  }
  return null;
}

export function runScroll(plan: ScrollPlan, elapsed: number, scroll: DndScrollFeel) {
  const ticks = Math.min(elapsed, 50) / scroll.interval;
  plan.el.scrollBy({ left: plan.x * ticks, top: plan.y * ticks, behavior: "instant" });
}

export type ScrollReach = Readonly<{ x: number; y: number; rtl: boolean }>;

function sideways(
  el: Element,
  width: number,
  intent: ScrollIntent,
  reach: ScrollReach | undefined,
) {
  const most = Math.min(el.scrollWidth - width, reach?.x ?? Infinity);
  if (reach?.rtl === true) {
    return {
      back: intent.left && el.scrollLeft > -most + 0.5,
      forward: intent.right && el.scrollLeft < -0.5,
    };
  }
  return {
    back: intent.left && el.scrollLeft > 0,
    forward: intent.right && el.scrollLeft < most - 0.5,
  };
}

export function reachOf(scrollers: readonly Element[]) {
  const reach = new Map<Element, ScrollReach>();
  for (const el of scrollers) {
    const page = isDocumentScroller(el);
    const view = el.ownerDocument.defaultView;
    const width = page ? (view?.innerWidth ?? el.clientWidth) : el.clientWidth;
    const height = page ? (view?.innerHeight ?? el.clientHeight) : el.clientHeight;
    const rtl = el.ownerDocument.defaultView?.getComputedStyle(el).direction === "rtl";
    reach.set(el, { x: el.scrollWidth - width, y: el.scrollHeight - height, rtl });
  }
  return reach;
}
