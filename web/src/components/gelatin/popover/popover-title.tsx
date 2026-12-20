import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { PopoverTitle as PopoverTitlePrimitive } from "@ui-sdk/react/popover";
import type { ComponentProps } from "react";

type PopoverTitleProps = ComponentProps<typeof PopoverTitlePrimitive>;

export function PopoverTitle({ className, ...props }: PopoverTitleProps) {
  return (
    <PopoverTitlePrimitive
      className={(state) => {
        return cn("text-sm font-medium text-foreground", resolveClassName(className, state));
      }}
      {...props}
    />
  );
}
