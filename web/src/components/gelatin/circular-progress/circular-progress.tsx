"use client";

import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { Progress as ProgressPrimitive } from "@ui-sdk/react/progress";
import type { ComponentProps } from "react";

import { circularRing, type RingTone } from "./circular-progress-variants";
import { RingContext } from "./ring-context";
import type { RingSize, RingVariant } from "./ring-geometry";
import { useRingRoot } from "./use-ring-root";

type CircularProgressProps = ComponentProps<typeof ProgressPrimitive> & {
  size?: RingSize;
  variant?: RingVariant;
  tone?: RingTone;
  segments?: number;
  animated?: boolean;
  appearance?: Appearance;
};

export function CircularProgress({
  size = "default",
  variant = "full",
  tone = "default",
  segments,
  animated = true,
  appearance: appearanceProp,
  className,
  ...props
}: CircularProgressProps) {
  const appearance = useAppearance(appearanceProp);
  const ring = useRingRoot({
    size,
    variant,
    tone,
    segments,
    animated,
    appearance,
    value: props.value,
    min: props.min,
    max: props.max,
    format: props.format,
    locale: props.locale,
  });
  return (
    <RingContext value={ring}>
      <ProgressPrimitive
        data-appearance={appearance}
        data-size={size}
        data-variant={variant}
        data-tone={tone}
        className={(state) => {
          return circularRing({ size }).root({ className: resolveClassName(className, state) });
        }}
        {...props}
      />
    </RingContext>
  );
}
