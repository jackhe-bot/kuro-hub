"use client";

import { readMotionTokens } from "@/components/gelatin/styles/motion-tokens";
import { createSizeObserver, type SizeObserver } from "@/components/gelatin/styles/observe-size";
import { type RefObject, useEffectEvent, useLayoutEffect, useRef } from "react";

type Size = { width: number; height: number };

function readSize(box: HTMLElement): Size {
  const { width, height } = box.getBoundingClientRect();
  const scaled = Math.abs(width - box.offsetWidth) > 1 || Math.abs(height - box.offsetHeight) > 1;
  return scaled ? { width: box.offsetWidth, height: box.offsetHeight } : { width, height };
}

function timingOf(box: HTMLElement): KeyframeAnimationOptions {
  const { panel, easePanel } = readMotionTokens(box);
  return { duration: panel * 1000, easing: `cubic-bezier(${easePanel.join(", ")})` };
}

export function useSizeMotion(
  boxRef: RefObject<HTMLElement | null>,
  content: string,
  skip: () => boolean,
  {
    axis = "width",
    measure = "commit",
  }: Readonly<{
    axis?: "width" | "height";
    measure?: "commit" | "next-frame";
  }> = {},
) {
  const shown = useRef<Size | null>(null);
  const sliding = useRef(false);
  const shouldSkip = useEffectEvent(skip);
  const watch = useRef<{ observer: SizeObserver; box: HTMLElement | null } | null>(null);
  const follow = useEffectEvent((box: HTMLElement) => {
    const { current } = watch;
    if (current === null || current.box === box) {
      return;
    }
    if (current.box !== null) {
      current.observer.unobserve(current.box);
    }
    current.box = box;
    current.observer.observe(box);
  });
  useLayoutEffect(() => {
    const observer = createSizeObserver(() => {
      const { box = null } = watch.current ?? {};
      if (
        box === null ||
        !box.isConnected ||
        sliding.current ||
        box.style.getPropertyValue(axis) !== ""
      ) {
        return;
      }
      const size = readSize(box);
      if (size[axis] > 0) {
        shown.current = size;
      }
    });
    watch.current = { observer, box: null };
    const box = boxRef.current;
    if (box !== null) {
      follow(box);
    }
    return () => {
      observer.disconnect();
      watch.current = null;
    };
  }, [boxRef, axis]);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box === null) {
      return undefined;
    }
    follow(box);
    const from = shown.current;
    if (from === null) {
      return undefined;
    }
    let animation: Animation | null = null;
    const slide = () => {
      const to = readSize(box);
      shown.current = to;
      if (content === "" || Math.abs(from[axis] - to[axis]) < 0.5 || shouldSkip()) {
        return;
      }
      const timing = timingOf(box);
      const started = box.animate(
        { [axis]: [`${String(from[axis])}px`, `${String(to[axis])}px`] },
        timing,
      );
      animation = started;
      sliding.current = true;
      started.addEventListener("finish", () => {
        if (animation === started) {
          animation = null;
          sliding.current = false;
        }
      });
    };
    let waiting = 0;
    if (measure === "next-frame") {
      box.style.setProperty(axis, `${String(from[axis])}px`);
      waiting = requestAnimationFrame(() => {
        box.style.removeProperty(axis);
        slide();
      });
    } else {
      slide();
    }
    return () => {
      cancelAnimationFrame(waiting);
      if (animation !== null) {
        shown.current = readSize(box);
        animation.cancel();
        animation = null;
        sliding.current = false;
      }
      box.style.removeProperty(axis);
    };
  }, [boxRef, content, axis, measure]);
}
