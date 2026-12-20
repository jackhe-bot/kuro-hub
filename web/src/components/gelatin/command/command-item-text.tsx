import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CommandItemText as CommandItemTextPrimitive } from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

type CommandItemTextProps = ComponentProps<typeof CommandItemTextPrimitive>;

export function CommandItemText({ className, ...props }: CommandItemTextProps) {
  return (
    <CommandItemTextPrimitive
      className={(state) => {
        return cn(
          "[&_mark]:rounded-xs [&_mark]:bg-primary/10 [&_mark]:text-foreground",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
