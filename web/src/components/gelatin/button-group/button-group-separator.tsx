"use client";

import { Separator } from "@/components/gelatin/separator/separator";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import type { ComponentProps } from "react";

type ButtonGroupSeparatorProps = ComponentProps<typeof Separator>;

export function ButtonGroupSeparator({
  orientation = "vertical",
  className,
  ...props
}: ButtonGroupSeparatorProps) {
  return (
    <Separator
      data-part="button-group-separator"
      orientation={orientation}
      className={(state) => {
        return cn(
          "relative m-0! self-stretch bg-input data-[orientation=horizontal]:mx-px! data-[orientation=horizontal]:w-auto data-[orientation=vertical]:my-px! data-[orientation=vertical]:h-auto",
          "[&:has(+:is([data-variant=default],[data-variant=destructive]))]:z-1 [&:has(+:is([data-variant=default],[data-variant=destructive]))]:before:absolute [&:has(+:is([data-variant=default],[data-variant=destructive]))]:before:inset-0 [&:has(+:is([data-variant=default],[data-variant=destructive]))]:data-[orientation=horizontal]:mx-0! [&:has(+:is([data-variant=default],[data-variant=destructive]))]:data-[orientation=horizontal]:-my-px! [&:has(+:is([data-variant=default],[data-variant=destructive]))]:data-[orientation=vertical]:-mx-px! [&:has(+:is([data-variant=default],[data-variant=destructive]))]:data-[orientation=vertical]:my-0!",
          "[&:has(+[data-variant=default])]:bg-primary [&:has(+[data-variant=default])]:before:bg-primary-foreground/24 [&:has(+[data-variant=destructive])]:bg-destructive [&:has(+[data-variant=destructive])]:before:bg-destructive-foreground/24",

          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
