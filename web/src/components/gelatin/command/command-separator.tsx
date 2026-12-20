import { listSeparator } from "@/components/gelatin/styles/list-separator";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CommandSeparator as CommandSeparatorPrimitive } from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

type CommandSeparatorProps = ComponentProps<typeof CommandSeparatorPrimitive>;

export function CommandSeparator({ className, ...props }: CommandSeparatorProps) {
  return (
    <CommandSeparatorPrimitive
      className={(state) => {
        return listSeparator({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
