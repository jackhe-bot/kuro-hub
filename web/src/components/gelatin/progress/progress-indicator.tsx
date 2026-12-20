import { setRefs } from "@/components/gelatin/hooks/set-refs";
import { gaugeTrack } from "@/components/gelatin/styles/gauge-track";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ProgressIndicator as ProgressIndicatorPrimitive } from "@ui-sdk/react/progress";
import { type ComponentProps, use, useRef } from "react";

import { ProgressLookContext } from "./progress-context";
import { useFillEntrance } from "./use-fill-entrance";

type ProgressIndicatorProps = ComponentProps<typeof ProgressIndicatorPrimitive>;

export function ProgressIndicator({ className, ref, ...props }: ProgressIndicatorProps) {
  const look = use(ProgressLookContext);
  const slots = look?.slots ?? gaugeTrack();
  const fill = useRef<HTMLDivElement>(null);
  useFillEntrance(fill, look?.busy ?? false);
  return (
    <ProgressIndicatorPrimitive
      className={(state) => {
        return slots.indicator({ className: resolveClassName(className, state) });
      }}
      ref={(node) => setRefs(node, fill, ref)}
      {...props}
    />
  );
}
