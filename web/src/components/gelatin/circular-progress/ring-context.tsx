import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { MotionValue } from "motion/react";
import { createContext, use } from "react";

import type { RingTone } from "./circular-progress-variants";
import type { RingGeometry, RingSize, RingVariant } from "./ring-geometry";

export type Ring = Readonly<{
  size: RingSize;
  variant: RingVariant;
  appearance: Appearance;
  tone: RingTone;
  animated: boolean;
  geometry: RingGeometry;
  segments: readonly string[] | null;
  share: MotionValue<number>;
  count: Readonly<{
    value: number | null;
    min: number;
    max: number;
    format: Intl.NumberFormatOptions | ((value: number) => string) | undefined;
    locale: string | undefined;
  }>;
}>;

export const RingContext = createContext<Ring | null>(null);

export const InsideTrackContext = createContext(false);

export function useRing(): Ring {
  const ring = use(RingContext);
  if (ring === null) {
    throw new Error(
      "A Circular Progress or Circular Meter part must be inside its root (CircularProgress or CircularMeter).",
    );
  }
  return ring;
}
