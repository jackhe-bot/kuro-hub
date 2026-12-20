import { listEmpty } from "@/components/gelatin/styles/list-empty";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SelectEmpty as SelectEmptyPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectEmptyProps = ComponentProps<typeof SelectEmptyPrimitive>;

export function SelectEmpty({ className, ...props }: SelectEmptyProps) {
  return (
    <SelectEmptyPrimitive
      className={(state) => {
        return listEmpty({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
