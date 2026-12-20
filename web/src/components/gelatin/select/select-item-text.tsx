import { listItemText } from "@/components/gelatin/styles/list-item-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SelectItemText as SelectItemTextPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectItemTextProps = ComponentProps<typeof SelectItemTextPrimitive>;

export function SelectItemText({ className, ...props }: SelectItemTextProps) {
  return (
    <SelectItemTextPrimitive
      className={(state) => {
        return listItemText({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
