import { menuSegmented } from "@/components/gelatin/styles/menu-indicator";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MenuRadioItem as DropdownMenuRadioItemPrimitive } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

type DropdownMenuSegmentedRadioItemProps = ComponentProps<typeof DropdownMenuRadioItemPrimitive>;

export function DropdownMenuSegmentedRadioItem({
  className,
  ...props
}: DropdownMenuSegmentedRadioItemProps) {
  return (
    <DropdownMenuRadioItemPrimitive
      data-part="menu-segmented-item"
      className={(state) => {
        return menuSegmented().item({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
