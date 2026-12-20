import { gaugeThickness, gaugeTrack } from "@/components/gelatin/styles/gauge-track";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ProgressTrack as ProgressTrackPrimitive } from "@ui-sdk/react/progress";
import { type ComponentProps, use } from "react";

import { ProgressLookContext } from "./progress-context";

type ProgressTrackProps = ComponentProps<typeof ProgressTrackPrimitive>;

export function ProgressTrack({ className, ...props }: ProgressTrackProps) {
  const look = use(ProgressLookContext);
  const slots = look?.slots ?? gaugeTrack();
  const thickness = look?.thickness ?? gaugeThickness({});
  return (
    <ProgressTrackPrimitive
      className={(state) => {
        return slots.track({ className: [thickness, resolveClassName(className, state)] });
      }}
      {...props}
    />
  );
}
