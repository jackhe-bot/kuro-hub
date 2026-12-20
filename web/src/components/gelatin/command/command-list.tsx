import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CommandList as CommandListPrimitive } from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

type CommandListProps = ComponentProps<typeof CommandListPrimitive>;

export function CommandList({ className, ...props }: CommandListProps) {
  return (
    <CommandListPrimitive
      className={(state) => {
        return cn(
          "max-h-75 scroll-py-1 overflow-x-hidden overflow-y-auto overscroll-contain scroll-fade p-1 pointer-fine:overscroll-none",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
