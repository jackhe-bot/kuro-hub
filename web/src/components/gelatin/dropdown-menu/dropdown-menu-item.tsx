import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { menuItem } from "@/components/gelatin/styles/menu-item";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MenuItem as DropdownMenuItemPrimitive } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

import { useFilteredOut } from "./dropdown-menu-filter-context";

type DropdownMenuItemProps = Omit<
  ComponentProps<typeof DropdownMenuItemPrimitive>,
  "destructive"
> & {
  variant?: "default" | "destructive";
  inset?: boolean;
  appearance?: Appearance;
  size?: ControlSize;
};

export function DropdownMenuItem({
  variant = "default",
  inset = false,
  appearance: appearanceProp,
  size: sizeProp,
  className,
  children,
  ...props
}: DropdownMenuItemProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  const filteredOut = useFilteredOut(
    props.label ?? (typeof children === "string" ? children : undefined),
  );
  if (filteredOut) {
    return null;
  }
  return (
    <DropdownMenuItemPrimitive
      destructive={variant === "destructive"}
      data-variant={variant}
      data-inset={inset ? "" : undefined}
      className={(state) => {
        return menuItem({
          appearance,
          size,
          indicator: inset ? "start" : "none",
          destructive: variant === "destructive",
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    >
      {children}
    </DropdownMenuItemPrimitive>
  );
}
