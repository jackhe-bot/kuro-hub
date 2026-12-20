import { keyCap } from "@/components/gelatin/styles/key-cap";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { DialogShortcut as DialogShortcutPrimitive } from "@ui-sdk/react/dialog";
import type { ComponentProps } from "react";

type DialogShortcutProps = ComponentProps<typeof DialogShortcutPrimitive>;

export function DialogShortcut({ className, ...props }: DialogShortcutProps) {
  return (
    <DialogShortcutPrimitive
      className={(state) => {
        return keyCap({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
