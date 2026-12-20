"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ProgressLabel } from "@ui-sdk/react/progress";
import { use, type ComponentProps } from "react";

import { ringText } from "./circular-progress-variants";
import { InsideTrackContext } from "./ring-context";

type CircularProgressLabelProps = ComponentProps<typeof ProgressLabel>;

export function CircularProgressLabel({ className, ...props }: CircularProgressLabelProps) {
  const inside = use(InsideTrackContext);
  return (
    <ProgressLabel
      className={(state) => {
        return ringText({ inside }).label({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
