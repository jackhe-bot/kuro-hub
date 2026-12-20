import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { PopoverDescription as PopoverDescriptionPrimitive } from "@ui-sdk/react/popover";
import type { ComponentProps } from "react";

type PopoverDescriptionProps = ComponentProps<typeof PopoverDescriptionPrimitive>;

export function PopoverDescription({ className, ...props }: PopoverDescriptionProps) {
  return (
    <PopoverDescriptionPrimitive
      className={(state) => {
        return cn("text-sm text-muted-foreground", resolveClassName(className, state));
      }}
      {...props}
    />
  );
}
