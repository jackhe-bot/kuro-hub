import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { modalPanel } from "@/components/gelatin/styles/modal-panel";
import { modalStack } from "@/components/gelatin/styles/modal-stack";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { AlertDialogContent as AlertDialogContentPrimitive } from "@ui-sdk/react/alert-dialog";
import type { ComponentProps } from "react";

import { AlertDialogOverlay } from "./alert-dialog-overlay";

type AlertDialogContentProps = ComponentProps<typeof AlertDialogContentPrimitive> & {
  size?: "default" | "sm";
  appearance?: Appearance;
};

export function AlertDialogContent({
  size = "default",
  appearance: appearanceProp,
  className,
  children,
  ...props
}: AlertDialogContentProps) {
  const appearance = useAppearance(appearanceProp);
  return (
    <>
      <AlertDialogOverlay />
      <AlertDialogContentPrimitive
        data-size={size}
        data-appearance={appearance}
        className={(state) => {
          return modalPanel({
            size,
            appearance,
            className: [
              modalStack(),
              "group/alert-dialog-content",
              resolveClassName(className, state),
            ],
          });
        }}
        {...props}
      >
        {(state) => {
          return (
            <ControlsProvider appearance={appearance}>
              {typeof children === "function" ? children(state) : children}
            </ControlsProvider>
          );
        }}
      </AlertDialogContentPrimitive>
    </>
  );
}
