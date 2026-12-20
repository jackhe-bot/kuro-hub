export type DndPoint = Readonly<{ x: number; y: number }>;

export type DndRect = Readonly<{
  top: number;
  left: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}>;

export type DndTransform = Readonly<{ x: number; y: number; scaleX: number; scaleY: number }>;

export const NO_TRANSFORM: DndTransform = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

export function rectOf(left: number, top: number, width: number, height: number): DndRect {
  return { top, left, width, height, right: left + width, bottom: top + height };
}

export function fromDomRect(rect: DOMRectReadOnly): DndRect {
  return rectOf(rect.left, rect.top, rect.width, rect.height);
}

export function translateRect(rect: DndRect, by: DndPoint): DndRect {
  return rectOf(rect.left + by.x, rect.top + by.y, rect.width, rect.height);
}

export function centerOf(rect: DndRect): DndPoint {
  return { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5 };
}

export function cornersOf(rect: DndRect): readonly DndPoint[] {
  return [
    { x: rect.left, y: rect.top },
    { x: rect.right, y: rect.top },
    { x: rect.left, y: rect.bottom },
    { x: rect.right, y: rect.bottom },
  ];
}

export function distanceBetween(a: DndPoint, b: DndPoint) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function isPointInRect(point: DndPoint, rect: DndRect) {
  return (
    rect.top <= point.y && point.y <= rect.bottom && rect.left <= point.x && point.x <= rect.right
  );
}

export function arrayMove<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) {
    next.splice(to < 0 ? next.length + to + 1 : to, 0, moved);
  }
  return next;
}

export function arraySwap<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const a = next[from];
  const b = next[to];
  if (a !== undefined && b !== undefined) {
    next[from] = b;
    next[to] = a;
  }
  return next;
}

export function transformStyle(transform: DndTransform | null) {
  if (transform === null) {
    return { translate: "", scale: "" };
  }
  const { x, y, scaleX, scaleY } = transform;
  return {
    translate: x === 0 && y === 0 ? "" : `${x}px ${y}px`,
    scale: scaleX === 1 && scaleY === 1 ? "" : `${scaleX} ${scaleY}`,
  };
}
