"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ProgressIndicator } from "@ui-sdk/react/progress";
import type { ComponentProps } from "react";

import { circularRing } from "./circular-progress-variants";
import { useRing } from "./ring-context";
import { RingFillSvg } from "./ring-fill-svg";
import { RingFill } from "./ring-fill";

type CircularProgressIndicatorProps = Omit<ComponentProps<typeof ProgressIndicator>, "children">;

export function CircularProgressIndicator({ className, ...props }: CircularProgressIndicatorProps) {
  const ring = useRing();
  const slots = circularRing({ appearance: ring.appearance, tone: ring.tone });
  return (
    <RingFillSvg>
      <ProgressIndicator
        render={<g />}
        className={(state) => {
          return slots.indicator({ className: resolveClassName(className, state) });
        }}
        {...props}
      >
        {(state) => {
          return <RingFill percent={state.percent} />;
        }}
      </ProgressIndicator>
    </RingFillSvg>
  );
}
