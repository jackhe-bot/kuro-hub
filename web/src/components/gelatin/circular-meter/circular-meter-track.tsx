"use client";

import { circularRing } from "@/components/gelatin/circular-progress/circular-progress-variants";
import { InsideTrackContext, useRing } from "@/components/gelatin/circular-progress/ring-context";
import { RingTrackRing } from "@/components/gelatin/circular-progress/ring-track-ring";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MeterTrack } from "@ui-sdk/react/meter";
import type { ComponentProps } from "react";

type CircularMeterTrackProps = ComponentProps<typeof MeterTrack>;

export function CircularMeterTrack({ className, children, ...props }: CircularMeterTrackProps) {
  const ring = useRing();
  return (
    <MeterTrack
      className={(state) => {
        return circularRing({ size: ring.size, variant: ring.variant }).track({
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    >
      {(state) => {
        return (
          <>
            <RingTrackRing />
            <InsideTrackContext value>
              {typeof children === "function" ? children(state) : children}
            </InsideTrackContext>
          </>
        );
      }}
    </MeterTrack>
  );
}
