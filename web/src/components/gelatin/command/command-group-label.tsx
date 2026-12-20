import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import { listLabel } from "@/components/gelatin/styles/list-label";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CommandGroupLabel as CommandGroupLabelPrimitive } from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

type CommandGroupLabelProps = ComponentProps<typeof CommandGroupLabelPrimitive>;

export function CommandGroupLabel({ className, ...props }: CommandGroupLabelProps) {
  const size = useControlSize(undefined);
  return (
    <CommandGroupLabelPrimitive
      className={(state) => {
        return listLabel({ size, className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
