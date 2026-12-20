import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import { listLabel } from "@/components/gelatin/styles/list-label";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MenuGroupLabel } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

type DropdownMenuLabelProps = ComponentProps<typeof MenuGroupLabel> & {
  inset?: boolean;
};

export function DropdownMenuLabel({ inset = false, className, ...props }: DropdownMenuLabelProps) {
  const size = useControlSize(undefined);
  return (
    <MenuGroupLabel
      data-inset={inset ? "" : undefined}
      className={(state) => {
        return listLabel({ size, inset, className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
