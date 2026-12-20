"use client";

import { usePageLocale } from "@/components/gelatin/hooks/use-page-locale";
import { numberFormatter } from "@ui-sdk/core/number";
import { type MotionValue, useMotionValueEvent, useTransform } from "motion/react";
import { useState } from "react";

import type { Ring } from "./ring-context";

function decimalsOf(number: number) {
  if (!Number.isFinite(number) || Number.isInteger(number)) {
    return 0;
  }
  return Math.min(3, String(number).split(".")[1]?.length ?? 0);
}

export function useRingCount(ring: Ring): MotionValue<string> | null {
  const { value, min, max, format, locale: localeProp } = ring.count;
  const locale = usePageLocale(localeProp);
  const decimals = Math.max(decimalsOf(min), decimalsOf(max), decimalsOf(value ?? 0));
  const valueOf = (share: number) => {
    const scale = 10 ** decimals;
    return Math.round((min + share * (max - min)) * scale) / scale;
  };
  const textOf = (shown: number) => {
    const span = max - min;
    const number = format ? shown : span === 0 ? 0 : (shown - min) / span;
    return typeof format === "function"
      ? format(number)
      : numberFormatter(locale, format ?? { style: "percent" }).format(number);
  };
  const text = useTransform(ring.share, (share) => {
    return textOf(valueOf(share));
  });
  const [moving, setMoving] = useState(() => {
    return valueOf(ring.share.get()) !== value;
  });
  useMotionValueEvent(ring.share, "change", (latest) => {
    const next = valueOf(latest) !== value;
    setMoving((previous) => {
      return previous === next ? previous : next;
    });
  });
  if (value === null || (!moving && valueOf(ring.share.get()) === value)) {
    return null;
  }
  return text;
}
