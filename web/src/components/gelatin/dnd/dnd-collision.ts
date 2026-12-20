import {
  centerOf,
  cornersOf,
  distanceBetween,
  type DndPoint,
  type DndRect,
  isPointInRect,
} from "./dnd-geometry";

export type DndDroppable = Readonly<{
  id: string;
  rect: DndRect;
  kind: "item" | "container";
  container: string | undefined;
}>;

export type CollisionArgs = Readonly<{
  active: string;
  collisionRect: DndRect;
  pointer: DndPoint | null;
  droppables: readonly DndDroppable[];
}>;

export type Collision = Readonly<{ id: string; value: number }>;

export type CollisionDetector = (args: CollisionArgs) => readonly Collision[];

function ascending(a: Collision, b: Collision) {
  return a.value - b.value;
}

function descending(a: Collision, b: Collision) {
  return b.value - a.value;
}

function rounded(value: number) {
  return Number(value.toFixed(4));
}

export const closestCenter: CollisionDetector = ({ collisionRect, droppables }) => {
  const middle = centerOf(collisionRect);
  return droppables
    .map((droppable) => {
      return { id: droppable.id, value: distanceBetween(centerOf(droppable.rect), middle) };
    })
    .toSorted(ascending);
};

export const closestCorners: CollisionDetector = ({ collisionRect, droppables }) => {
  const corners = cornersOf(collisionRect);
  return droppables
    .map((droppable) => {
      const theirs = cornersOf(droppable.rect);
      let sum = 0;
      for (const [index, corner] of corners.entries()) {
        const other = theirs[index];
        sum += other === undefined ? 0 : distanceBetween(other, corner);
      }
      return { id: droppable.id, value: rounded(sum / 4) };
    })
    .toSorted(ascending);
};

export function intersectionRatio(entry: DndRect, target: DndRect) {
  const top = Math.max(target.top, entry.top);
  const left = Math.max(target.left, entry.left);
  const right = Math.min(target.right, entry.right);
  const bottom = Math.min(target.bottom, entry.bottom);
  if (left >= right || top >= bottom) {
    return 0;
  }
  const shared = (right - left) * (bottom - top);
  return rounded(shared / (target.width * target.height + entry.width * entry.height - shared));
}

export const rectIntersection: CollisionDetector = ({ collisionRect, droppables }) => {
  const hits: Collision[] = [];
  for (const droppable of droppables) {
    const value = intersectionRatio(droppable.rect, collisionRect);
    if (value > 0) {
      hits.push({ id: droppable.id, value });
    }
  }
  return hits.toSorted(descending);
};

export const pointerWithin: CollisionDetector = ({ pointer, droppables }) => {
  if (pointer === null) {
    return [];
  }
  const hits: Collision[] = [];
  for (const droppable of droppables) {
    if (isPointInRect(pointer, droppable.rect)) {
      let sum = 0;
      for (const corner of cornersOf(droppable.rect)) {
        sum += distanceBetween(pointer, corner);
      }
      hits.push({ id: droppable.id, value: rounded(sum / 4) });
    }
  }
  return hits.toSorted(ascending);
};

export const COLLISION_DETECTORS = {
  closestCenter,
  closestCorners,
  rectIntersection,
  pointerWithin,
} as const satisfies Record<string, CollisionDetector>;

export type CollisionName = keyof typeof COLLISION_DETECTORS;

export type BoardHit = Readonly<{ hit: string | null; last: string | null }>;

export function boardCollision(
  args: CollisionArgs,
  context: Readonly<{
    items: Readonly<Record<string, readonly string[]>>;
    last: string | null;
    movedToNewContainer: boolean;
  }>,
): BoardHit {
  const { items } = context;
  if (Object.hasOwn(items, args.active)) {
    const columns = args.droppables.filter((droppable) => {
      return droppable.kind === "container";
    });
    const hit = closestCenter({ ...args, droppables: columns })[0]?.id ?? null;
    return { hit, last: hit ?? context.last };
  }
  const underPointer = pointerWithin(args);
  const hits = underPointer.length > 0 ? underPointer : rectIntersection(args);
  let hit = hits[0]?.id ?? null;
  if (hit !== null) {
    const inside = items[hit];
    if (inside !== undefined && inside.length > 0) {
      const container = hit;
      const members = new Set(inside);
      const children = args.droppables.filter((droppable) => {
        return droppable.id !== container && members.has(droppable.id);
      });
      hit = closestCenter({ ...args, droppables: children })[0]?.id ?? null;
    }
    return { hit, last: hit };
  }
  const last = context.movedToNewContainer ? args.active : context.last;
  return { hit: last, last };
}
