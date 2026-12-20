import { itemIcon } from "@/components/gelatin/styles/item-icon";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CommandItemIcon as CommandItemIconPrimitive } from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

type CommandItemIconProps = ComponentProps<typeof CommandItemIconPrimitive>;

export function CommandItemIcon({ className, ...props }: CommandItemIconProps) {
  return (
    <CommandItemIconPrimitive
      className={(state) => {
        return itemIcon({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
