"use client";
import { bindShown } from "@/components/gelatin/styles/bind-shown";
import { ms } from "@/components/gelatin/styles/motion-tokens";
import { clamp } from "@ui-sdk/core/number";
import { type RefObject, useLayoutEffect, useRef } from "react";

const STEP = 0.03;
const SPREAD = 0.3;
const WAVE_SECONDS = 1.6;
const WAVE_LOW = 0.15;

export function useTrackSegments(
  ref: RefObject<HTMLElement | SVGElement | null>,
  fraction: number | null,
  count: number,
) {
  const filled = fraction === null ? 0 : Math.round(clamp(fraction, 0, 1) * count);
  const previous = useRef<number | null>(null);

  useLayoutEffect(() => {
    const root = ref.current;
    if (root === null || fraction === null) {
      return undefined;
    }
    const from = previous.current ?? filled;
    previous.current = filled;
    const changed = Math.abs(filled - from);
    const step = changed === 0 ? 0 : Math.min(STEP, SPREAD / changed);
    const cells = root.querySelectorAll<HTMLElement | SVGElement>("[data-segment-fill]");
    for (const [index, cell] of [...cells].entries()) {
      const rank = filled >= from ? index - from : from - 1 - index;
      cell.style.transitionDelay = `${Math.max(0, rank) * step}s`;
      cell.toggleAttribute("data-filled", index < filled);
    }
    return undefined;
  }, [ref, fraction, filled]);

  useLayoutEffect(() => {
    const root = ref.current;
    if (root === null || fraction !== null) {
      return undefined;
    }
    const cells = [...root.querySelectorAll<HTMLElement | SVGElement>("[data-segment-fill]")];
    let waves: Animation[] = [];
    const stop = () => {
      for (const wave of waves) {
        wave.cancel();
      }
      waves = [];
    };
    const unbind = bindShown(root, (shown) => {
      stop();
      if (!shown) {
        return;
      }
      waves = cells.map((cell, index) => {
        return cell.animate(
          { opacity: [WAVE_LOW, 1, WAVE_LOW] },
          {
            duration: ms(WAVE_SECONDS),
            delay: ms((index / cells.length) * (WAVE_SECONDS / 2)),
            easing: "linear",
            iterations: Number.POSITIVE_INFINITY,
            fill: "backwards",
          },
        );
      });
    });
    return () => {
      unbind();
      stop();
    };
  }, [ref, fraction]);

  return filled;
}
