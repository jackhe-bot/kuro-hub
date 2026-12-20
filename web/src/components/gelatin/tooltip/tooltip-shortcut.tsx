import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { TooltipShortcut as TooltipShortcutPrimitive } from "@ui-sdk/react/tooltip";
import type { ComponentProps } from "react";

type TooltipShortcutProps = ComponentProps<typeof TooltipShortcutPrimitive>;

export function TooltipShortcut({ className, ...props }: TooltipShortcutProps) {
  return (
    <TooltipShortcutPrimitive
      className={(state) => {
        return cn(
          "ms-2 text-background/60 in-data-[appearance=native]:text-muted-foreground",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
