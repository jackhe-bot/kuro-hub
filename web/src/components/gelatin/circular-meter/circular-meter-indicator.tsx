"use client";

import { circularRing } from "@/components/gelatin/circular-progress/circular-progress-variants";
import { useRing } from "@/components/gelatin/circular-progress/ring-context";
import { RingFill } from "@/components/gelatin/circular-progress/ring-fill";
import { RingFillSvg } from "@/components/gelatin/circular-progress/ring-fill-svg";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MeterIndicator } from "@ui-sdk/react/meter";
import type { ComponentProps } from "react";

type CircularMeterIndicatorProps = Omit<ComponentProps<typeof MeterIndicator>, "children">;

export function CircularMeterIndicator({ className, ...props }: CircularMeterIndicatorProps) {
  const ring = useRing();
  const slots = circularRing({ appearance: ring.appearance, tone: ring.tone });
  return (
    <RingFillSvg>
      <MeterIndicator
        render={<g />}
        className={(state) => {
          return slots.indicator({ className: resolveClassName(className, state) });
        }}
        {...props}
      >
        {(state) => {
          return <RingFill percent={state.percent} />;
        }}
      </MeterIndicator>
    </RingFillSvg>
  );
}
