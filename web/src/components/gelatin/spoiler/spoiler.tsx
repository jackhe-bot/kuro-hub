"use client";

import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import type { StateOf } from "@ui-sdk/core";
import { type PartProps, usePart, usePrimitive } from "@ui-sdk/react/primitive";

import { spoiler, type SpoilerOptions } from "./spoiler-primitive";

type SpoilerProps = SpoilerOptions & PartProps<"div", StateOf<typeof spoiler, "root">>;

export function Spoiler({
  open,
  defaultOpen,
  onOpenChange,
  onOpenChangeComplete,
  disabled,
  maxHeight,
  fade,
  controller,
  className,
  ...props
}: SpoilerProps) {
  const handle = usePrimitive(spoiler, {
    open,
    defaultOpen,
    onOpenChange,
    onOpenChangeComplete,
    disabled,
    maxHeight,
    fade,
    controller,
  });
  return usePart(
    handle,
    "root",
    {},
    {
      className: (state) => {
        return cn("flex flex-col items-start gap-2", resolveClassName(className, state));
      },
      ...props,
    },
    "div",
  );
}
