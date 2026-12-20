import { modalBackdrop } from "@/components/gelatin/styles/modal-backdrop";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { AlertDialogBackdrop } from "@ui-sdk/react/alert-dialog";
import type { ComponentProps } from "react";

type AlertDialogOverlayProps = ComponentProps<typeof AlertDialogBackdrop>;

export function AlertDialogOverlay({ className, ...props }: AlertDialogOverlayProps) {
  return (
    <AlertDialogBackdrop
      className={(state) => {
        return modalBackdrop({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
