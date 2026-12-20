import { itemIcon } from "@/components/gelatin/styles/item-icon";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MenuItemIcon as MenuItemIconPrimitive } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

type DropdownMenuItemIconProps = ComponentProps<typeof MenuItemIconPrimitive>;

export function DropdownMenuItemIcon({ className, ...props }: DropdownMenuItemIconProps) {
  return (
    <MenuItemIconPrimitive
      className={(state) => {
        return itemIcon({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
