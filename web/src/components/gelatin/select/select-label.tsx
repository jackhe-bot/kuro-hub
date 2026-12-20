import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import { listLabel } from "@/components/gelatin/styles/list-label";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SelectGroupLabel } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectLabelProps = ComponentProps<typeof SelectGroupLabel>;

export function SelectLabel({ className, ...props }: SelectLabelProps) {
  const size = useControlSize(undefined);
  return (
    <SelectGroupLabel
      className={(state) => {
        return listLabel({ size, className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
