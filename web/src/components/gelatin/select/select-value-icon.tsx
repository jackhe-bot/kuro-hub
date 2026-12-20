import { cn } from "@/components/gelatin/styles/cn";
import { itemIcon } from "@/components/gelatin/styles/item-icon";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SelectValueIcon as SelectValueIconPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectValueIconProps = ComponentProps<typeof SelectValueIconPrimitive>;

export function SelectValueIcon({ className, ...props }: SelectValueIconProps) {
  return (
    <span
      aria-hidden
      data-slot="select-value-icon-box"
      className={cn(itemIcon(), "in-data-placeholder:hidden")}
    >
      <SelectValueIconPrimitive
        className={(state) => {
          return itemIcon({ className: resolveClassName(className, state) });
        }}
        {...props}
      />
    </span>
  );
}
