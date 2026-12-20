"use client";

import { usePushOnChange } from "@/components/gelatin/hooks/use-push-on-change";
import { cssEase, ms, readMotionTokens } from "@/components/gelatin/styles/motion-tokens";
import { isRTL } from "@ui-sdk/core";
import type { RefObject } from "react";

export function useFillEntrance(ref: RefObject<HTMLElement | null>, busy: boolean) {
  usePushOnChange([busy], () => {
    const element = ref.current;
    if (element === null || busy) {
      return;
    }
    const target = getComputedStyle(element).translate;
    const rtl = isRTL(element);
    const tokens = readMotionTokens(element);
    element.animate(
      { translate: [rtl ? "100% 0" : "-100% 0", target === "none" ? "0 0" : target] },
      { duration: ms(tokens.panel), easing: cssEase(tokens.easePanel) },
    );
  });
}
