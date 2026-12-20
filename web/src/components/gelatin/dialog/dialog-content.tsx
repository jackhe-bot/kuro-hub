import { buttonVariants } from "@/components/gelatin/button/button-variants";
import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { commonMessages, useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { XIcon } from "@phosphor-icons/react/ssr";
import { DialogClose, DialogContent as DialogContentPrimitive } from "@ui-sdk/react/dialog";
import type { ComponentProps } from "react";
import type { VariantProps } from "tailwind-variants/config";

import { DialogOverlay } from "./dialog-overlay";
import { dialogContentVariants } from "./dialog-variants";

type DialogContentProps = ComponentProps<typeof DialogContentPrimitive> & {
  showCloseButton?: boolean;
  appearance?: Appearance;
  size?: VariantProps<typeof dialogContentVariants>["size"];
};

export function DialogContent({
  showCloseButton = true,
  appearance: appearanceProp,
  size,
  className,
  children,
  ...props
}: DialogContentProps) {
  const messages = useMessages("common", commonMessages);
  const appearance = useAppearance(appearanceProp);
  return (
    <>
      <DialogOverlay />
      <DialogContentPrimitive
        data-appearance={appearance}
        className={(state) => {
          return dialogContentVariants({
            appearance,
            size,
            closeButton: showCloseButton,
            className: resolveClassName(className, state),
          });
        }}
        {...props}
      >
        {(state) => {
          return (
            <ControlsProvider appearance={appearance}>
              {typeof children === "function" ? children(state) : children}
              {showCloseButton ? (
                <DialogClose
                  aria-label={messages.close}
                  className={buttonVariants({
                    appearance,
                    variant: "ghost",
                    size: "icon-sm",
                    className: "absolute top-3 end-3 text-muted-foreground",
                  })}
                >
                  <XIcon aria-hidden />
                </DialogClose>
              ) : null}
            </ControlsProvider>
          );
        }}
      </DialogContentPrimitive>
    </>
  );
}
