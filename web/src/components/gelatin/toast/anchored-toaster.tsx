"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { position } from "@ui-sdk/core";
import { Toast as ToastPrimitive, ToastRegion } from "@ui-sdk/react/toast";
import type { ComponentProps } from "react";

import { anchoredToaster, type AnchoredToastSpot } from "./anchored-toast";
import { ToastArrow } from "./toast-arrow";
import { ToastDescription } from "./toast-description";
import { queueToaster, type ToastQueue } from "./toast-queue";
import { ToastTitle } from "./toast-title";

const anchored = tv({
  slots: {
    region: "pointer-events-none fixed start-0 top-0 z-[100] size-0",
    toast: [
      "group/toast pointer-events-auto z-[100] flex max-w-60 flex-col gap-0.5 rounded-md bg-foreground px-2.5 py-1 text-xs text-background shadow-md select-none",
      "origin-(--transform-origin) transition-[opacity,scale] duration-(--duration-fade) ease-(--ease-fade)",
      "data-ending-style:scale-96 data-ending-style:opacity-0 data-starting-style:scale-96 data-starting-style:opacity-0",
      "[&_[data-slot=toast-description]]:text-xs",
    ],
  },
});

type AnchoredToasterProps = Omit<ComponentProps<typeof ToastRegion>, "children" | "toaster"> & {
  toaster?: ToastQueue;
  arrow?: boolean;
};

const SPOTS = new WeakMap<object, AnchoredToastSpot>();

function placeOf(data: unknown): AnchoredToastSpot | undefined {
  if (typeof data !== "object" || data === null || !("anchor" in data)) {
    return undefined;
  }
  const known = SPOTS.get(data);
  if (known !== undefined) {
    return known;
  }
  const { anchor } = data;
  if (!(anchor instanceof Element)) {
    return undefined;
  }
  const side = "side" in data ? data.side : undefined;
  const align = "align" in data ? data.align : undefined;
  const sideOffset = "sideOffset" in data ? data.sideOffset : undefined;
  const spot: AnchoredToastSpot = {
    anchor,
    side: side === "bottom" || side === "left" || side === "right" ? side : "top",
    align: align === "start" || align === "end" ? align : "center",
    sideOffset: typeof sideOffset === "number" ? sideOffset : 10,
  };
  SPOTS.set(data, spot);
  return spot;
}

const PLACERS = new WeakMap<
  AnchoredToastSpot,
  (el: HTMLElement | null) => (() => void) | undefined
>();

function placerOf(place: AnchoredToastSpot) {
  const known = PLACERS.get(place);
  if (known !== undefined) {
    return known;
  }
  const placer = (el: HTMLElement | null) => {
    if (el === null) {
      return undefined;
    }
    return position(place.anchor, el, {
      side: place.side,
      align: place.align,
      sideOffset: place.sideOffset,
      collisionPadding: 8,
      arrow: () => {
        return el.querySelector<HTMLElement>("[data-slot=toast-arrow]");
      },
      arrowPadding: 6,
    });
  };
  PLACERS.set(place, placer);
  return placer;
}

export function AnchoredToaster({
  toaster: queue = anchoredToaster,
  arrow = true,
  className,
  ...props
}: AnchoredToasterProps) {
  const styles = anchored();
  return (
    <ToastRegion
      toaster={queueToaster(queue)}
      maxVisible={8}
      className={(state) => {
        return styles.region({ className: resolveClassName(className, state) });
      }}
      {...props}
    >
      {(item) => {
        const place = placeOf(item.data);
        return (
          <ToastPrimitive
            data-variant="inverse"
            ref={place === undefined ? undefined : placerOf(place)}
            className={styles.toast()}
          >
            {arrow ? <ToastArrow /> : null}
            <ToastTitle />
            {item.description === undefined ||
            item.description === null ||
            item.description === "" ? null : (
              <ToastDescription />
            )}
          </ToastPrimitive>
        );
      }}
    </ToastRegion>
  );
}
