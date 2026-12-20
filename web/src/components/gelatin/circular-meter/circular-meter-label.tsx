"use client";

import { ringText } from "@/components/gelatin/circular-progress/circular-progress-variants";
import { InsideTrackContext } from "@/components/gelatin/circular-progress/ring-context";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MeterLabel } from "@ui-sdk/react/meter";
import { use, type ComponentProps } from "react";

type CircularMeterLabelProps = ComponentProps<typeof MeterLabel>;

export function CircularMeterLabel({ className, ...props }: CircularMeterLabelProps) {
  const inside = use(InsideTrackContext);
  return (
    <MeterLabel
      className={(state) => {
        return ringText({ inside }).label({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
