"use client";
import { useShareSpring } from "@/components/gelatin/hooks/use-share-spring";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { clamp } from "@ui-sdk/core/number";

import type { RingTone } from "./circular-progress-variants";
import type { Ring } from "./ring-context";
import { ringGeometry, ringSegments, type RingSize, type RingVariant } from "./ring-geometry";

type RingRootOptions = Readonly<{
  size: RingSize;
  variant: RingVariant;
  tone: RingTone;
  segments: number | undefined;
  animated: boolean;
  appearance: Appearance;
  value: number | null | undefined;
  min: number | undefined;
  max: number | undefined;
  format: Ring["count"]["format"];
  locale: string | undefined;
}>;

export function useRingRoot({
  size,
  variant,
  tone,
  segments,
  animated,
  appearance,
  value: valueProp,
  min: minProp,
  max: maxProp,
  format,
  locale,
}: RingRootOptions): Ring {
  const min = minProp ?? 0;
  const max = Math.max(min, maxProp ?? 100);
  const value = valueProp ?? null;
  const target = value === null || max <= min ? 0 : clamp((value - min) / (max - min), 0, 1);
  const share = useShareSpring(target, { instant: !animated || value === null, startSpeed: 7 });
  return {
    share,
    count: { value, min, max, format, locale },
    size,
    variant,
    appearance,
    tone,
    animated,
    geometry: ringGeometry(size, variant),
    segments: ringSegments(size, variant, segments),
  };
}
