import { buttonVariants } from "@/components/gelatin/button/button-variants";
import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { commonMessages, useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { edgePanel } from "@/components/gelatin/styles/edge-panel";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { XIcon } from "@phosphor-icons/react/ssr";
import { DrawerClose, DrawerContent } from "@ui-sdk/react/drawer";
import type { ComponentProps } from "react";

import { SheetOverlay } from "./sheet-overlay";

type SheetContentProps = ComponentProps<typeof DrawerContent> & {
  showCloseButton?: boolean;
  appearance?: Appearance;
};

export function SheetContent({
  showCloseButton = true,
  appearance: appearanceProp,
  className,
  children,
  ...props
}: SheetContentProps) {
  const messages = useMessages("common", commonMessages);
  const appearance = useAppearance(appearanceProp);
  return (
    <>
      <SheetOverlay />
      <DrawerContent
        data-appearance={appearance}
        className={(state) => {
          return edgePanel({
            kind: "sheet",
            appearance,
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
                <DrawerClose
                  aria-label={messages.close}
                  className={buttonVariants({
                    appearance,
                    variant: "ghost",
                    size: "icon-sm",
                    className: "absolute top-3 end-3 text-muted-foreground",
                  })}
                >
                  <XIcon aria-hidden />
                </DrawerClose>
              ) : null}
            </ControlsProvider>
          );
        }}
      </DrawerContent>
    </>
  );
}
