import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { popupArrow } from "@/components/gelatin/styles/popup-arrow";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { PopoverArrow as PopoverArrowPrimitive } from "@ui-sdk/react/popover";
import type { ComponentProps } from "react";

type PopoverArrowProps = ComponentProps<typeof PopoverArrowPrimitive> & {
  appearance?: Appearance;
};

export function PopoverArrow({
  appearance: appearanceProp,
  className,
  ...props
}: PopoverArrowProps) {
  const appearance = useAppearance(appearanceProp);
  return (
    <PopoverArrowPrimitive
      className={(state) => {
        return popupArrow({
          tone: "popover",
          appearance,
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
