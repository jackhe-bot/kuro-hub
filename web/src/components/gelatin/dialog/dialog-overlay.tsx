import { modalBackdrop } from "@/components/gelatin/styles/modal-backdrop";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { DialogBackdrop } from "@ui-sdk/react/dialog";
import type { ComponentProps } from "react";

type DialogOverlayProps = ComponentProps<typeof DialogBackdrop>;

export function DialogOverlay({ className, ...props }: DialogOverlayProps) {
  return (
    <DialogBackdrop
      className={(state) => {
        return modalBackdrop({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
