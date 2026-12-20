import { itemIcon } from "@/components/gelatin/styles/item-icon";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SelectItemIcon as SelectItemIconPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectItemIconProps = ComponentProps<typeof SelectItemIconPrimitive>;

export function SelectItemIcon({ className, ...props }: SelectItemIconProps) {
  return (
    <SelectItemIconPrimitive
      className={(state) => {
        return itemIcon({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
