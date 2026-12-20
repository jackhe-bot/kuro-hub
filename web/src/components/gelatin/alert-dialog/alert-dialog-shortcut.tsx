import { keyCap } from "@/components/gelatin/styles/key-cap";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { AlertDialogShortcut as AlertDialogShortcutPrimitive } from "@ui-sdk/react/alert-dialog";
import type { ComponentProps } from "react";

type AlertDialogShortcutProps = ComponentProps<typeof AlertDialogShortcutPrimitive>;

export function AlertDialogShortcut({ className, ...props }: AlertDialogShortcutProps) {
  return (
    <AlertDialogShortcutPrimitive
      className={(state) => {
        return keyCap({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
