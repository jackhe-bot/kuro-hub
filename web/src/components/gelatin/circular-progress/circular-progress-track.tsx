"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ProgressTrack } from "@ui-sdk/react/progress";
import type { ComponentProps } from "react";

import { circularRing } from "./circular-progress-variants";
import { InsideTrackContext, useRing } from "./ring-context";
import { RingTrackRing } from "./ring-track-ring";

type CircularProgressTrackProps = ComponentProps<typeof ProgressTrack>;

export function CircularProgressTrack({
  className,
  children,
  ...props
}: CircularProgressTrackProps) {
  const ring = useRing();
  return (
    <ProgressTrack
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
    </ProgressTrack>
  );
}
