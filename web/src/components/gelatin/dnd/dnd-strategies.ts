import { arrayMove, type DndRect, type DndTransform, NO_TRANSFORM } from "./dnd-geometry";

export type SortingArgs = Readonly<{
  rects: readonly DndRect[];
  activeRect: DndRect | null;
  activeIndex: number;
  overIndex: number;
  index: number;
}>;

export type SortingStrategy = (args: SortingArgs) => DndTransform | null;

function itemGap(rects: readonly DndRect[], index: number, activeIndex: number, axis: "x" | "y") {
  const current = rects[index];
  const previous = rects[index - 1];
  const next = rects[index + 1];
  if (current === undefined) {
    return 0;
  }
  const start = axis === "y" ? "top" : "left";
  const end = axis === "y" ? "bottom" : "right";
  const between = (a: DndRect, b: DndRect) => Math.max(b[start] - a[end], a[start] - b[end]);
  const before = previous === undefined ? undefined : between(previous, current);
  const after = next === undefined ? undefined : between(current, next);
  return (activeIndex < index ? (before ?? after) : (after ?? before)) ?? 0;
}

function listStrategy(axis: "x" | "y"): SortingStrategy {
  return ({ rects, activeRect: fallback, activeIndex, overIndex, index }) => {
    const active = rects[activeIndex] ?? fallback;
    if (active === null) {
      return null;
    }
    const start = axis === "y" ? "top" : "left";
    const end = axis === "y" ? "bottom" : "right";
    const size = axis === "y" ? active.height : active.width;
    const [first] = rects;
    const last = rects.at(-1);
    const way = first !== undefined && last !== undefined && last[start] < first[start] ? -1 : 1;
    const along = (offset: number): DndTransform => {
      return axis === "y" ? { ...NO_TRANSFORM, y: offset } : { ...NO_TRANSFORM, x: offset };
    };
    if (index === activeIndex) {
      const over = rects[overIndex];
      if (over === undefined) {
        return null;
      }
      return along(
        activeIndex < overIndex === way > 0 ? over[end] - active[end] : over[start] - active[start],
      );
    }
    const gap = itemGap(rects, index, activeIndex, axis);
    if (index > activeIndex && index <= overIndex) {
      return along(way * (-size - gap));
    }
    if (index < activeIndex && index >= overIndex) {
      return along(way * (size + gap));
    }
    return NO_TRANSFORM;
  };
}

export const verticalListSorting = listStrategy("y");

export const horizontalListSorting = listStrategy("x");

function towards(from: DndRect, to: DndRect): DndTransform {
  return {
    x: to.left + to.width / 2 - (from.left + from.width / 2),
    y: to.top + to.height / 2 - (from.top + from.height / 2),
    scaleX: to.width / from.width,
    scaleY: to.height / from.height,
  };
}

const movedCache = new WeakMap<
  readonly DndRect[],
  Readonly<{ from: number; to: number; moved: readonly DndRect[] }>
>();
function movedRects(rects: readonly DndRect[], from: number, to: number) {
  const cached = movedCache.get(rects);
  if (cached !== undefined && cached.from === from && cached.to === to) {
    return cached.moved;
  }
  const moved = arrayMove(rects, from, to);
  movedCache.set(rects, { from, to, moved });
  return moved;
}

export const rectSorting: SortingStrategy = ({ rects, activeIndex, overIndex, index }) => {
  const moved = movedRects(rects, overIndex, activeIndex);
  const from = rects[index];
  const to = moved[index];
  return from === undefined || to === undefined ? null : towards(from, to);
};

export const rectSwapping: SortingStrategy = ({ rects, activeIndex, overIndex, index }) => {
  const other = index === activeIndex ? overIndex : index === overIndex ? activeIndex : -1;
  const from = rects[index];
  const to = rects[other];
  return other === -1 || from === undefined || to === undefined ? null : towards(from, to);
};

export const SORTING_STRATEGIES = {
  vertical: verticalListSorting,
  horizontal: horizontalListSorting,
  grid: rectSorting,
  swap: rectSwapping,
} as const satisfies Record<string, SortingStrategy>;

export type SortingName = keyof typeof SORTING_STRATEGIES;
