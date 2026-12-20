import { observeDom } from "@/components/gelatin/styles/observe-dom";

const ALWAYS_DROPS = [
  "id",
  "tabindex",
  "aria-label",
  "aria-describedby",
  "data-dnd-item",
  "data-dragging",
  "data-dropping",
  "data-blocked",
  "data-settling",
  "data-moving",
] as const;

const ENGINE_STYLES = ["translate", "scale", "transition", "z-index", "position"] as const;

export type DndCopyItemOptions = Readonly<{
  slot?: string;
  drop?: readonly string[];
  deep?: boolean;
  follow?: boolean;
  fill?: boolean;
  wrap?: (clone: HTMLElement) => HTMLElement;
}>;

export function copyItem(item: HTMLElement, host: HTMLElement, options: DndCopyItemOptions = {}) {
  const clone = item.cloneNode(true) as HTMLElement;
  const names = [...ALWAYS_DROPS, ...(options.drop ?? [])];
  const strip = () => {
    for (const el of options.deep === true ? [clone, ...clone.querySelectorAll("*")] : [clone]) {
      for (const name of names) {
        el.removeAttribute(name);
      }
    }
    for (const el of clone.querySelectorAll("[id]")) {
      el.removeAttribute("id");
    }
  };
  strip();
  for (const property of ENGINE_STYLES) {
    clone.style.removeProperty(property);
  }
  if (options.slot !== undefined) {
    clone.dataset.slot = options.slot;
  }
  clone.toggleAttribute("data-drag-preview", true);
  clone.inert = true;
  if (options.fill !== false) {
    clone.style.width = "100%";
    clone.style.height = "100%";
    clone.style.margin = "0";
  }
  const placed = options.wrap?.(clone) ?? clone;
  host.append(placed);
  const unwatch =
    options.follow === true
      ? observeDom(item, { children: true, text: true, subtree: true }, () => {
          clone.replaceChildren(
            ...Array.from(item.childNodes, (node) => {
              return node.cloneNode(true);
            }),
          );
          strip();
        })
      : undefined;
  return {
    clone,
    stop: () => {
      unwatch?.();
      placed.remove();
    },
  };
}
