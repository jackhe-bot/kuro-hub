import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { popupSurface } from "@/components/gelatin/styles/popup-surface";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MenuContent as DropdownMenuContentPrimitive } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

type DropdownMenuContentProps = ComponentProps<typeof DropdownMenuContentPrimitive> & {
  appearance?: Appearance;
};

export function DropdownMenuContent({
  sideOffset = 4,
  appearance: appearanceProp,
  className,
  children,
  ...props
}: DropdownMenuContentProps) {
  const appearance = useAppearance(appearanceProp);
  return (
    <DropdownMenuContentPrimitive
      sideOffset={sideOffset}
      data-appearance={appearance}
      className={(state) => {
        return popupSurface({
          appearance,
          className: [
            "has-data-[slot=dropdown-menu-input]:flex has-data-[slot=dropdown-menu-input]:min-w-56 has-data-[slot=dropdown-menu-input]:flex-col has-data-[slot=dropdown-menu-input]:overflow-hidden",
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
    </DropdownMenuContentPrimitive>
  );
}
