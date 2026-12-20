"use client";

import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { GaugeTone } from "@/components/gelatin/styles/gauge-bar";
import {
  GAUGE_SEGMENT_COUNTS,
  type GaugeVariant,
  gaugeThickness,
  gaugeTrack,
} from "@/components/gelatin/styles/gauge-track";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import {
  Progress as ProgressPrimitive,
  ProgressTrack as ProgressTrackPrimitive,
} from "@ui-sdk/react/progress";
import type { ComponentProps } from "react";

import { GaugeSegments } from "./gauge-segments";
import { ProgressLookContext } from "./progress-context";
import { ProgressIndicator } from "./progress-indicator";
import { ProgressTrack } from "./progress-track";

type ProgressProps = ComponentProps<typeof ProgressPrimitive> & {
  appearance?: Appearance;
  tone?: GaugeTone;
  glow?: boolean;
  thickness?: "thin" | "thick";
  variant?: GaugeVariant;
  segments?: number;
  segmentSize?: "xs" | "sm" | "default" | "lg";
  rounded?: "default" | "full";
};

export function Progress({
  appearance: appearanceProp,
  tone = "default",
  glow = false,
  thickness,
  variant = "bar",
  segments,
  segmentSize,
  rounded,
  value,
  min = 0,
  max = 100,
  className,
  children,
  ...props
}: ProgressProps) {
  const appearance = useAppearance(appearanceProp);
  const slots = gaugeTrack({
    appearance,
    tone,
    fill: tone,
    glow,
    variant,
    segmentSize,
    rounded,
  });
  const busy = value === null || value === undefined;
  const look = { slots, thickness: gaugeThickness({ thickness }), busy };
  const fraction = busy || max <= min ? null : (value - min) / (max - min);
  return (
    <ProgressPrimitive
      data-appearance={appearance}
      data-tone={tone}
      data-variant={variant}
      value={value}
      min={min}
      max={max}
      className={(state) => {
        return slots.root({
          className: ["[--gauge-fill:var(--progress-value)]", resolveClassName(className, state)],
        });
      }}
      {...props}
    >
      {(state) => {
        return (
          <>
            {typeof children === "function" ? children(state) : children}
            {variant === "bar" ? (
              <ProgressLookContext value={look}>
                <ProgressTrack>
                  <ProgressIndicator />
                </ProgressTrack>
              </ProgressLookContext>
            ) : (
              <ProgressTrackPrimitive className={slots.segments()}>
                <GaugeSegments
                  slot="progress"
                  fraction={fraction}
                  count={Math.max(1, Math.round(segments ?? GAUGE_SEGMENT_COUNTS[variant]))}
                  className={slots.segments()}
                  segmentClassName={slots.segment()}
                  fillClassName={slots.segmentFill()}
                />
              </ProgressTrackPrimitive>
            )}
          </>
        );
      }}
    </ProgressPrimitive>
  );
}
