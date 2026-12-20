import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CommandGroup as CommandGroupPrimitive } from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

type CommandGroupProps = ComponentProps<typeof CommandGroupPrimitive>;

export function CommandGroup({ className, ...props }: CommandGroupProps) {
  return (
    <CommandGroupPrimitive
      className={(state) => {
        return cn("overflow-hidden text-foreground", resolveClassName(className, state));
      }}
      {...props}
    />
  );
}
