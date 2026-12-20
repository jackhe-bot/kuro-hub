"use client";

import {
  circularRing,
  type RingTone,
} from "@/components/gelatin/circular-progress/circular-progress-variants";
import { RingContext } from "@/components/gelatin/circular-progress/ring-context";
import type { RingSize, RingVariant } from "@/components/gelatin/circular-progress/ring-geometry";
import { useRingRoot } from "@/components/gelatin/circular-progress/use-ring-root";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { LEVEL_TONES, meterLevel } from "@/components/gelatin/format/meter-level";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { Meter as MeterPrimitive } from "@ui-sdk/react/meter";
import type { ComponentProps } from "react";

type CircularMeterProps = ComponentProps<typeof MeterPrimitive> & {
  size?: RingSize;
  variant?: RingVariant;
  low?: number;
  high?: number;
  optimum?: number;
  tone?: RingTone;
  segments?: number;
  animated?: boolean;
  appearance?: Appearance;
};

export function CircularMeter({
  size = "default",
  variant = "full",
  low,
  high,
  optimum,
  tone: toneProp,
  segments,
  animated = true,
  appearance: appearanceProp,
  className,
  ...props
}: CircularMeterProps) {
  const appearance = useAppearance(appearanceProp);
  const level = meterLevel(props.value, {
    min: props.min ?? 0,
    max: Math.max(props.min ?? 0, props.max ?? 100),
    low,
    high,
    optimum,
  });
  const tone = toneProp ?? (level === null ? "default" : LEVEL_TONES[level]);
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
      <MeterPrimitive
        data-appearance={appearance}
        data-size={size}
        data-variant={variant}
        data-tone={tone}
        data-level={level ?? undefined}
        className={(state) => {
          return circularRing({ size }).root({ className: resolveClassName(className, state) });
        }}
        {...props}
      />
    </RingContext>
  );
}
