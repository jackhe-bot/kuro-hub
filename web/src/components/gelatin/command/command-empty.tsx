import { listEmpty } from "@/components/gelatin/styles/list-empty";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CommandEmpty as CommandEmptyPrimitive } from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

type CommandEmptyProps = ComponentProps<typeof CommandEmptyPrimitive>;

export function CommandEmpty({ className, ...props }: CommandEmptyProps) {
  return (
    <CommandEmptyPrimitive
      className={(state) => {
        return listEmpty({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
