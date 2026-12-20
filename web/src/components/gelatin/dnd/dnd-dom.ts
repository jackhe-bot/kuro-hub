import { observeDom } from "@/components/gelatin/styles/observe-dom";
import { createAtom } from "@xstate/store";
import { cancelFrame, frame } from "motion";

import type { DndTiming } from "./dnd-feel";
import { type DndPoint, type DndTransform, transformStyle } from "./dnd-geometry";

export function transitionOf(timing: DndTiming | null) {
  return timing === null
    ? "none"
    : `translate ${timing.duration}ms ${timing.easing}, scale ${timing.duration}ms ${timing.easing}`;
}

export function drawnOffset(el: HTMLElement): DndPoint {
  const [x = "0", y = "0"] = el.style.translate.split(" ");
  return { x: Number.parseFloat(x) || 0, y: Number.parseFloat(y) || 0 };
}

export function draw(el: HTMLElement, transform: DndTransform | null, transition: string) {
  const { translate, scale } = transformStyle(transform);
  const { style } = el;
  if (style.transition !== transition) {
    style.transition = transition;
  }
  if (style.translate !== translate) {
    style.translate = translate;
  }
  if (style.scale !== scale) {
    style.scale = scale;
  }
}

export function clearDrawn(el: HTMLElement) {
  const { style } = el;
  style.removeProperty("translate");
  style.removeProperty("scale");
  style.removeProperty("transition");
}

export function afterCommit(
  root: Element | undefined,
  then: () => void,
  attributes?: readonly string[],
) {
  const once = createAtom(false);
  const watch = createAtom<Readonly<{ stop: () => void }> | null>(null);
  const run = () => {
    if (!once.get()) {
      once.set(true);
      watch.get()?.stop();
      cancelFrame(run);
      then();
    }
  };
  if (root !== undefined) {
    watch.set({ stop: observeDom(root, { children: true, subtree: true, attributes }, run) });
  }
  frame.read(run);
}

export function preventDefault(event: Event) {
  event.preventDefault();
}

export function markPage(doc: Document, on: boolean) {
  const { style } = doc.documentElement;
  const mark = style.getPropertyValue("--dnd-page");
  if (!on) {
    if (mark.includes("cursor")) {
      style.removeProperty("cursor");
    }
    if (mark.includes("select")) {
      style.removeProperty("-webkit-user-select");
      style.removeProperty("user-select");
    }
    style.removeProperty("--dnd-page");
    return;
  }
  if (mark !== "") {
    return;
  }
  const wrote: string[] = [];
  if (style.cursor === "") {
    style.cursor = "grabbing";
    wrote.push("cursor");
  }
  if (style.userSelect === "") {
    style.setProperty("-webkit-user-select", "none");
    style.userSelect = "none";
    wrote.push("select");
  }
  style.setProperty("--dnd-page", wrote.join(" ") || "none");
}

export function raise(el: HTMLElement, on: boolean) {
  const { style } = el;
  const mark = style.getPropertyValue("--dnd-raised");
  if (!on) {
    if (mark === "") {
      return;
    }
    style.removeProperty("z-index");
    if (mark.includes("position")) {
      style.removeProperty("position");
    }
    style.removeProperty("--dnd-raised");
    return;
  }
  if (mark !== "" || style.zIndex !== "") {
    return;
  }
  const fixed = getComputedStyle(el).position === "static";
  style.zIndex = "1";
  if (fixed) {
    style.position = "relative";
    style.setProperty("--dnd-raised", "z position");
  } else {
    style.setProperty("--dnd-raised", "z");
  }
}

function swallow(event: MouseEvent) {
  event.stopPropagation();
  event.preventDefault();
}

export function swallowClick(doc: Document) {
  doc.addEventListener("click", swallow, { capture: true, once: true });
  queueMicrotask(() => {
    setTimeout(() => {
      doc.removeEventListener("click", swallow, { capture: true });
    }, 0);
  });
}

const INTERACTIVE = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "label",
  "summary",
  "[contenteditable]",
  "[role=button]",
  "[role=checkbox]",
  "[role=switch]",
  "[role=slider]",
  "[role=textbox]",
  "[role=combobox]",
  "[role=menuitem]",
  "[role=menuitemcheckbox]",
  "[role=menuitemradio]",
].join(", ");

export function onControl(target: EventTarget | null, item: Element) {
  const control = target instanceof Element ? target.closest(INTERACTIVE) : null;
  return (
    control !== null &&
    control !== item &&
    item.contains(control) &&
    !control.hasAttribute("data-dnd-handle")
  );
}

export function placeOverlayAt(
  overlay: HTMLElement,
  rect: Readonly<{ top: number; left: number; width: number; height: number }>,
  ownSize = false,
) {
  const { style } = overlay;
  style.overflow = "visible";
  style.pointerEvents = "none";
  style.border = "0";
  style.padding = "0";
  style.background = "transparent";
  style.color = "inherit";
  style.position = "fixed";
  style.margin = "0";
  style.inset = "auto";
  style.top = `${rect.top}px`;
  style.left = `${rect.left}px`;
  style.width = ownSize ? "max-content" : `${rect.width}px`;
  style.height = ownSize ? "auto" : `${rect.height}px`;
  if (overlay.popover === "manual" && !overlay.matches(":popover-open")) {
    overlay.showPopover();
  }
}
