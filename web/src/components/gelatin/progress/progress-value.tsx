import { gaugeTrack } from "@/components/gelatin/styles/gauge-track";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ProgressValue as ProgressValuePrimitive } from "@ui-sdk/react/progress";
import type { ComponentProps } from "react";

type ProgressValueProps = ComponentProps<typeof ProgressValuePrimitive>;

export function ProgressValue({ className, ...props }: ProgressValueProps) {
  return (
    <ProgressValuePrimitive
      className={(state) => {
        return gaugeTrack().value({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
