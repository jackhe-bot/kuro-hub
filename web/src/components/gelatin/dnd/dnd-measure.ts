import { type DndRect, rectOf } from "./dnd-geometry";

export function parseTranslate(value: string) {
  if (value === "" || value === "none") {
    return { x: 0, y: 0 };
  }
  const [x = "0", y = "0"] = value.split(" ");
  return { x: Number.parseFloat(x) || 0, y: Number.parseFloat(y) || 0 };
}

function parseScale(value: string) {
  if (value === "" || value === "none") {
    return { x: 1, y: 1 };
  }
  const [x = "1", y = x] = value.split(" ");
  return { x: Number.parseFloat(x) || 1, y: Number.parseFloat(y) || 1 };
}

export function layoutRect(
  el: Element,
  zoom = 1,
): DndRect {
  const box = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const own = parseTranslate(style.translate);
  const move = { x: own.x * zoom, y: own.y * zoom };
  const size = parseScale(style.scale);
  const width = box.width / size.x;
  const height = box.height / size.y;
  return rectOf(
    box.left - move.x - (width - box.width) / 2,
    box.top - move.y - (height - box.height) / 2,
    width,
    height,
  );
}

export function windowRect(view: Window | null): DndRect {
  return rectOf(0, 0, view?.innerWidth ?? 0, view?.innerHeight ?? 0);
}
