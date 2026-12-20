import type { ReactNode } from "react";

import { createToaster, type QueueToastOptions } from "./toast-queue";

export type AnchoredToastPlace = Readonly<{
  anchor: Element;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  sideOffset?: number;
}>;

export type AnchoredToastSpot = Readonly<{
  anchor: Element;
  side: "top" | "bottom" | "left" | "right";
  align: "start" | "center" | "end";
  sideOffset: number;
}>;

export const anchoredToaster = createToaster();

export function anchoredToast(
  place: Element | AnchoredToastPlace,
  message: ReactNode,
  options: QueueToastOptions = {},
) {
  const where = place instanceof Element ? { anchor: place } : place;
  return anchoredToaster({ ...options, title: message, data: where });
}
