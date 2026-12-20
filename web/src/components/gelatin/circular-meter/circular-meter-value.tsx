"use client";

import { ringText } from "@/components/gelatin/circular-progress/circular-progress-variants";
import { InsideTrackContext, useRing } from "@/components/gelatin/circular-progress/ring-context";
import { RingCountText } from "@/components/gelatin/circular-progress/ring-count-text";
import { useRingCount } from "@/components/gelatin/circular-progress/use-ring-count";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MeterValue } from "@ui-sdk/react/meter";
import { use, type ComponentProps } from "react";

type CircularMeterValueProps = ComponentProps<typeof MeterValue>;

export function CircularMeterValue({ className, children, ...props }: CircularMeterValueProps) {
  const ring = useRing();
  const inside = use(InsideTrackContext);
  const counting = useRingCount(ring);
  return (
    <MeterValue
      className={(state) => {
        return ringText({ inside, size: ring.size }).value({
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    >
      {children ??
        ((state) => {
          return counting === null ? state.text : <RingCountText text={counting} />;
        })}
    </MeterValue>
  );
}
