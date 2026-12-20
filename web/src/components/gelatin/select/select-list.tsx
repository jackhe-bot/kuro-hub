import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SelectList as SelectListPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectListProps = ComponentProps<typeof SelectListPrimitive>;

export function SelectList({ className, ...props }: SelectListProps) {
  return (
    <SelectListPrimitive
      className={(state) => {
        return cn("max-h-72 scroll-py-1 overflow-y-auto p-1", resolveClassName(className, state));
      }}
      {...props}
    />
  );
}
