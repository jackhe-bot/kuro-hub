import { buttonVariants } from "@/components/gelatin/button/button-variants";
import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { commonMessages, useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { XIcon } from "@phosphor-icons/react/ssr";
import { PopoverClose, PopoverContent as PopoverContentPrimitive } from "@ui-sdk/react/popover";
import type { ComponentProps } from "react";

import { popoverContentVariants } from "./popover-variants";

type PopoverContentProps = ComponentProps<typeof PopoverContentPrimitive> & {
  appearance?: Appearance;
  padding?: "default" | "tight" | "none";
  showCloseButton?: boolean;
};

export function PopoverContent({
  align = "center",
  sideOffset = 4,
  appearance: appearanceProp,
  padding = "default",
  showCloseButton = false,
  className,
  children,
  ...props
}: PopoverContentProps) {
  const appearance = useAppearance(appearanceProp);
  const messages = useMessages("common", commonMessages);
  return (
    <PopoverContentPrimitive
      align={align}
      sideOffset={sideOffset}
      data-appearance={appearance}
      className={(state) => {
        return popoverContentVariants({
          appearance,
          padding,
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
              <PopoverClose
                aria-label={messages.close}
                className={buttonVariants({
                  appearance,
                  variant: "ghost",
                  size: "icon-xs",
                  className: "hit-area absolute top-2.5 end-2.5 text-muted-foreground",
                })}
              >
                <XIcon aria-hidden />
              </PopoverClose>
            ) : null}
          </ControlsProvider>
        );
      }}
    </PopoverContentPrimitive>
  );
}
