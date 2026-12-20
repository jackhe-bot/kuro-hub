import { bindMenuSegmentedPill, menuSegmented } from "@/components/gelatin/styles/menu-indicator";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MenuRadioGroup as DropdownMenuRadioGroupPrimitive } from "@ui-sdk/react/menu";
import { mergeProps } from "@ui-sdk/react/primitive";
import type { ComponentProps } from "react";

type DropdownMenuSegmentedRadioGroupProps = ComponentProps<typeof DropdownMenuRadioGroupPrimitive>;

export function DropdownMenuSegmentedRadioGroup({
  className,
  children,
  ...props
}: DropdownMenuSegmentedRadioGroupProps) {
  const slots = menuSegmented();
  return (
    <DropdownMenuRadioGroupPrimitive
      data-part="menu-segmented-group"
      className={(state) => {
        return slots.track({ className: resolveClassName(className, state) });
      }}
      {...mergeProps({ ref: bindMenuSegmentedPill }, props)}
    >
      {(state) => {
        return (
          <>
            <span aria-hidden data-slot="menu-segmented-pill" className={slots.indicator()} />
            {typeof children === "function" ? children(state) : children}
          </>
        );
      }}
    </DropdownMenuRadioGroupPrimitive>
  );
}
