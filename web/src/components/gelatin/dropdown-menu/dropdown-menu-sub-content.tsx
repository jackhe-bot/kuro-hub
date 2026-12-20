import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { popupSurface } from "@/components/gelatin/styles/popup-surface";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MenuSubContent as DropdownMenuSubContentPrimitive } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

type DropdownMenuSubContentProps = ComponentProps<typeof DropdownMenuSubContentPrimitive> & {
  appearance?: Appearance;
};

export function DropdownMenuSubContent({
  sideOffset = 4,
  appearance: appearanceProp,
  className,
  children,
  ...props
}: DropdownMenuSubContentProps) {
  const appearance = useAppearance(appearanceProp);
  return (
    <DropdownMenuSubContentPrimitive
      sideOffset={sideOffset}
      data-appearance={appearance}
      className={(state) => {
        return popupSurface({
          appearance,
          className: ["shadow-lg", resolveClassName(className, state)],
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
    </DropdownMenuSubContentPrimitive>
  );
}
