import { listSeparator } from "@/components/gelatin/styles/list-separator";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SelectSeparator as SelectSeparatorPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectSeparatorProps = ComponentProps<typeof SelectSeparatorPrimitive>;

export function SelectSeparator({ className, ...props }: SelectSeparatorProps) {
  return (
    <SelectSeparatorPrimitive
      className={(state) => {
        return listSeparator({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
