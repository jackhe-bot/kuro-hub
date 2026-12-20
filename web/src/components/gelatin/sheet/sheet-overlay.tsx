import { modalBackdrop } from "@/components/gelatin/styles/modal-backdrop";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { DrawerBackdrop } from "@ui-sdk/react/drawer";
import type { ComponentProps } from "react";

type SheetOverlayProps = ComponentProps<typeof DrawerBackdrop>;

export function SheetOverlay({ className, ...props }: SheetOverlayProps) {
  return (
    <DrawerBackdrop
      className={(state) => {
        return modalBackdrop({ motion: "managed", className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
