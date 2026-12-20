import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MenuGroup as DropdownMenuGroupPrimitive } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

type DropdownMenuGroupProps = ComponentProps<typeof DropdownMenuGroupPrimitive>;

export function DropdownMenuGroup({ className, ...props }: DropdownMenuGroupProps) {
  return (
    <DropdownMenuGroupPrimitive
      className={(state) => {
        return cn("not-has-[[role^=menuitem]]:hidden", resolveClassName(className, state));
      }}
      {...props}
    />
  );
}
