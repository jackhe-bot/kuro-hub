import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { popupSurface } from "@/components/gelatin/styles/popup-surface";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SelectContent as SelectContentPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectContentProps = ComponentProps<typeof SelectContentPrimitive> & {
  appearance?: Appearance;
};

export function SelectContent({
  alignItemWithTrigger = true,
  appearance: appearanceProp,
  className,
  children,
  ...props
}: SelectContentProps) {
  const appearance = useAppearance(appearanceProp);
  return (
    <SelectContentPrimitive
      alignItemWithTrigger={alignItemWithTrigger}
      data-appearance={appearance}
      className={(state) => {
        return popupSurface({
          appearance,
          motion: alignItemWithTrigger ? "none" : "scale",
          className: [
            "min-w-(--anchor-width)",
            "has-data-[slot=select-input-wrapper]:flex has-data-[slot=select-input-wrapper]:flex-col has-data-[slot=select-input-wrapper]:overflow-hidden has-data-[slot=select-input-wrapper]:[--popup-inset:0px]",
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
    </SelectContentPrimitive>
  );
}
