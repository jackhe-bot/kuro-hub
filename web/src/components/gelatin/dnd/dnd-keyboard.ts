import { closestCorners, type DndDroppable } from "./dnd-collision";
import type { DndPoint, DndRect } from "./dnd-geometry";

export type DndArrow = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

export function isArrow(key: string): key is DndArrow {
  return key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight";
}

export type KeyboardStepArgs = Readonly<{
  arrow: DndArrow;
  active: string;
  collisionRect: DndRect;
  droppables: readonly DndDroppable[];
  over: string | null;
  items: Readonly<Record<string, readonly string[]>>;
  mode: "list" | "board";
}>;

function containerOf(items: KeyboardStepArgs["items"], id: string) {
  for (const [container, inside] of Object.entries(items)) {
    if (inside.includes(id)) {
      return container;
    }
  }
  return undefined;
}

export function keyboardStep(args: KeyboardStepArgs): DndPoint | undefined {
  const { arrow, collisionRect: from, mode, items, active } = args;
  const draggingContainer = Object.hasOwn(items, active);
  const ahead = args.droppables.filter((droppable) => {
    const { rect } = droppable;
    const filled = droppable.kind === "container" && (items[droppable.id]?.length ?? 0) > 0;
    if (mode === "board" && (draggingContainer ? droppable.kind !== "container" : filled)) {
      return false;
    }
    if (arrow === "ArrowDown") {
      return from.top < rect.top;
    }
    if (arrow === "ArrowUp") {
      return from.top > rect.top;
    }
    if (mode === "board") {
      return arrow === "ArrowLeft" ? from.left >= rect.right : from.right <= rect.left;
    }
    return arrow === "ArrowLeft" ? from.left > rect.left : from.left < rect.left;
  });
  const hits = closestCorners({
    active,
    collisionRect: from,
    pointer: null,
    droppables: ahead,
  });
  let target = hits[0]?.id;
  if (mode === "list" && target === args.over && hits.length > 1) {
    target = hits[1]?.id;
  }
  const droppable = ahead.find((entry) => {
    return entry.id === target;
  });
  if (droppable === undefined) {
    return undefined;
  }
  const { rect } = droppable;
  if (mode === "board") {
    return droppable.kind === "container" && !draggingContainer
      ? {
          x: rect.left + rect.width / 2 - from.width / 2,
          y: rect.top + rect.height / 2 - from.height / 2,
        }
      : { x: rect.left, y: rect.top };
  }
  const here = containerOf(items, active);
  const there = droppable.kind === "item" ? containerOf(items, droppable.id) : undefined;
  const list = here === undefined ? undefined : items[here];
  const after =
    here !== undefined &&
    here === there &&
    list !== undefined &&
    list.indexOf(active) < list.indexOf(droppable.id);
  if (!after) {
    return { x: rect.left, y: rect.top };
  }
  const edge = travelEdge(from, rect);
  return edge.x !== rect.left && edge.y !== rect.top ? { x: rect.left, y: rect.top } : edge;
}

export function travelEdge(from: DndRect, rect: DndRect) {
  return {
    x: rect.left > from.left ? rect.right - from.width : rect.left,
    y: rect.top > from.top ? rect.bottom - from.height : rect.top,
  };
}
