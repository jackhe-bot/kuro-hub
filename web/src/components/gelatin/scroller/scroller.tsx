"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { createParts } from "@ui-sdk/react/primitive";
import { ScrollArea } from "@ui-sdk/react/scroll-area";
import type { ComponentProps } from "react";

import { scroller, type ScrollerOptions } from "./scroller-primitive";

const { Root: ScrollerRoot } = createParts(scroller, {});

const scrollerRoot = tv({
  base: "group/scroller relative flex max-w-full min-w-0 flex-row",
  variants: {
    variant: {
      plain: "",
      track: "overflow-hidden bg-muted [&_[data-slot=scroller-row]>:only-child]:bg-transparent",
    },
    rounded: {
      default: "",
      full: "",
    },
  },
  compoundVariants: [
    { variant: "track", rounded: "default", className: "rounded-lg" },
    { variant: "track", rounded: "full", className: "rounded-full" },
  ],
  defaultVariants: { variant: "plain", rounded: "default" },
});

type ScrollerProps = ScrollerOptions &
  ComponentProps<typeof ScrollArea> & {
    variant?: "plain" | "track";
    rounded?: "default" | "full";
  };

export function Scroller({
  scrollAmount,
  dragScroll,
  disabled,
  variant = "plain",
  rounded = "default",
  className,
  children,
  ...props
}: ScrollerProps) {
  if (disabled === true) {
    return (
      <ScrollerRoot scrollAmount={scrollAmount} dragScroll={dragScroll} disabled={disabled}>
        {typeof children === "function" ? null : children}
      </ScrollerRoot>
    );
  }
  return (
    <ScrollerRoot scrollAmount={scrollAmount} dragScroll={dragScroll} disabled={disabled}>
      <ScrollArea
        data-variant={variant}
        data-rounded={rounded}
        className={(state) => {
          return scrollerRoot({
            variant,
            rounded,
            className: resolveClassName(className, state),
          });
        }}
        {...props}
      >
        {children}
      </ScrollArea>
    </ScrollerRoot>
  );
}
