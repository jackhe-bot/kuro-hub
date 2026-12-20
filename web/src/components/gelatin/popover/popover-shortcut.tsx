import { keyCap } from "@/components/gelatin/styles/key-cap";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { PopoverShortcut as PopoverShortcutPrimitive } from "@ui-sdk/react/popover";
import type { ComponentProps } from "react";

type PopoverShortcutProps = ComponentProps<typeof PopoverShortcutPrimitive>;

export function PopoverShortcut({ className, ...props }: PopoverShortcutProps) {
  return (
    <PopoverShortcutPrimitive
      className={(state) => {
        return keyCap({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
