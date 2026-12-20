"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ProgressValue } from "@ui-sdk/react/progress";
import { use, type ComponentProps } from "react";

import { ringText } from "./circular-progress-variants";
import { InsideTrackContext, useRing } from "./ring-context";
import { RingCountText } from "./ring-count-text";
import { useRingCount } from "./use-ring-count";

type CircularProgressValueProps = ComponentProps<typeof ProgressValue>;

export function CircularProgressValue({
  className,
  children,
  ...props
}: CircularProgressValueProps) {
  const ring = useRing();
  const inside = use(InsideTrackContext);
  const counting = useRingCount(ring);
  return (
    <ProgressValue
      className={(state) => {
        return ringText({ inside, size: ring.size }).value({
          className: [
            inside ? undefined : "data-complete:text-foreground",
            resolveClassName(className, state),
          ],
        });
      }}
      {...props}
    >
      {children ??
        ((state) => {
          return counting === null ? state.text : <RingCountText text={counting} />;
        })}
    </ProgressValue>
  );
}
