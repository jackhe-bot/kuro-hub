import { keyCap } from "@/components/gelatin/styles/key-cap";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { DrawerShortcut as DrawerShortcutPrimitive } from "@ui-sdk/react/drawer";
import type { ComponentProps } from "react";

type SheetShortcutProps = ComponentProps<typeof DrawerShortcutPrimitive>;

export function SheetShortcut({ className, ...props }: SheetShortcutProps) {
  return (
    <DrawerShortcutPrimitive
      className={(state) => {
        return keyCap({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
