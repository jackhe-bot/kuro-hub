import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { popupArrow } from "@/components/gelatin/styles/popup-arrow";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SelectArrow as SelectArrowPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectArrowProps = ComponentProps<typeof SelectArrowPrimitive>;

export function SelectArrow({ className, ...props }: SelectArrowProps) {
  const appearance = useAppearance(undefined);
  return (
    <SelectArrowPrimitive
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
