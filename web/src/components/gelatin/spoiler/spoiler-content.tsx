"use client";

import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import type { StateOf } from "@ui-sdk/core";
import { type PartProps, usePart } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";

import { SpoilerBody } from "./spoiler-body";
import { spoiler } from "./spoiler-primitive";

type SpoilerContentProps = Omit<PartProps<"div", StateOf<typeof spoiler, "panel">>, "children"> & {
  children?: ReactNode;
  bodyClassName?: string;
};

export function SpoilerContent({
  className,
  bodyClassName,
  children,
  ...props
}: SpoilerContentProps) {
  return usePart(
    spoiler,
    "panel",
    {},
    {
      className: (state) => {
        return cn(
          "relative w-full overflow-y-clip [--spoiler-fade:24px]",
          "h-(--spoiler-panel-height) transition-[height,mask-position] duration-(--duration-panel) ease-(--ease-panel)",
          "data-rest:h-auto",
          "data-overflowing:data-ending-style:h-(--spoiler-max-height) data-overflowing:data-rest:h-(--spoiler-max-height) data-overflowing:data-starting-style:h-(--spoiler-max-height)",
          "data-overflowing:data-fade:[mask-image:linear-gradient(to_bottom,var(--color-foreground)_calc(100%_-_var(--spoiler-fade)),transparent)] data-overflowing:data-fade:[mask-size:100%_calc(100%_+_var(--spoiler-fade))] data-overflowing:data-fade:[mask-position:0_0] data-overflowing:data-fade:mask-no-repeat",
          "data-overflowing:data-fade:data-ending-style:[mask-position:0_100%] data-overflowing:data-fade:data-rest:[mask-position:0_100%] data-overflowing:data-fade:data-starting-style:[mask-position:0_100%]",
          resolveClassName(className, state),
        );
      },
      children: <SpoilerBody className={bodyClassName}>{children}</SpoilerBody>,
      ...props,
    },
    "div",
  );
}
