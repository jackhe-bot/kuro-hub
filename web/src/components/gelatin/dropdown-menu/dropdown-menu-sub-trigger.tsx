import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { menuItem } from "@/components/gelatin/styles/menu-item";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CaretRightIcon } from "@phosphor-icons/react/ssr";
import { MenuSubTrigger as DropdownMenuSubTriggerPrimitive } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

import { useFilteredOut } from "./dropdown-menu-filter-context";

type DropdownMenuSubTriggerProps = ComponentProps<typeof DropdownMenuSubTriggerPrimitive> & {
  inset?: boolean;
  appearance?: Appearance;
  size?: ControlSize;
};

export function DropdownMenuSubTrigger({
  inset = false,
  appearance: appearanceProp,
  size: sizeProp,
  className,
  children,
  ...props
}: DropdownMenuSubTriggerProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  const filteredOut = useFilteredOut(typeof children === "string" ? children : undefined);
  if (filteredOut) {
    return null;
  }
  return (
    <DropdownMenuSubTriggerPrimitive
      data-inset={inset ? "" : undefined}
      className={(state) => {
        return menuItem({
          appearance,
          size,
          indicator: inset ? "start" : "none",
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    >
      {(state) => {
        return (
          <>
            {typeof children === "function" ? children(state) : children}
            <CaretRightIcon aria-hidden className="ms-auto rtl:-scale-x-100" />
          </>
        );
      }}
    </DropdownMenuSubTriggerPrimitive>
  );
}
