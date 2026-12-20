import { gaugeTrack } from "@/components/gelatin/styles/gauge-track";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ProgressLabel as ProgressLabelPrimitive } from "@ui-sdk/react/progress";
import type { ComponentProps } from "react";

type ProgressLabelProps = ComponentProps<typeof ProgressLabelPrimitive>;

export function ProgressLabel({ className, ...props }: ProgressLabelProps) {
  return (
    <ProgressLabelPrimitive
      className={(state) => {
        return gaugeTrack().label({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
