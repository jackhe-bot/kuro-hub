import { roleWhenNamed } from "@/components/gelatin/styles/named-role";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import {
  ScrollAreaContent,
  ScrollAreaCorner,
  ScrollArea as ScrollAreaPrimitive,
  ScrollAreaViewport,
} from "@ui-sdk/react/scroll-area";
import type { ComponentProps } from "react";

import { ScrollAreaScrollToEnd } from "./scroll-area-scroll-to-end";
import { ScrollBar } from "./scroll-bar";

const scrollArea = tv({
  slots: {
    root: [
      "relative flex flex-col overflow-hidden",
      "[&:not(:has(>[data-slot=scroll-area-scrollbar][data-orientation=horizontal],>[data-slot=scroll-area-viewport]>[data-slot=scroll-area-content]>[data-slot=scroll-area-scrollbar][data-orientation=horizontal]))>[data-slot=scroll-area-viewport]]:overflow-x-hidden!",
      "[&:not(:has(>[data-slot=scroll-area-scrollbar][data-orientation=vertical],>[data-slot=scroll-area-viewport]>[data-slot=scroll-area-content]>[data-slot=scroll-area-scrollbar][data-orientation=vertical]))>[data-slot=scroll-area-viewport]]:overflow-y-hidden!",
    ],
    viewport: "size-full min-h-0 rounded-[inherit] outline-none",
    content:
      "[[data-slot=scroll-area]:has(>[data-slot=scroll-area-scrollbar][data-orientation=horizontal],>[data-slot=scroll-area-viewport]>[data-slot=scroll-area-content]>[data-slot=scroll-area-scrollbar][data-orientation=horizontal])>[data-slot=scroll-area-viewport]>&]:min-w-fit",
    end: "block h-0 snap-end",
  },
  variants: {
    focusRing: {
      outside: {
        root: "has-[>[data-slot=scroll-area-viewport]:focus-visible]:ring-3 has-[>[data-slot=scroll-area-viewport]:focus-visible]:ring-ring/50",
      },
      inset: {
        root: "after:pointer-events-none after:absolute after:inset-0 after:z-10 after:rounded-[inherit] has-[>[data-slot=scroll-area-viewport]:focus-visible]:after:ring-3 has-[>[data-slot=scroll-area-viewport]:focus-visible]:after:ring-ring/50 has-[>[data-slot=scroll-area-viewport]:focus-visible]:after:ring-inset",
      },
    },
    stickToEnd: {
      true: {
        viewport:
          "[&:not([data-at-x-start],[data-overflow-x])]:snap-y [&:not([data-at-x-start],[data-overflow-x])]:snap-mandatory",
      },
      false: {},
    },
    fade: {
      none: {},
      vertical: { viewport: "scroll-fade" },
      horizontal: { viewport: "scroll-fade-x" },
      both: { viewport: "scroll-fade-xy" },
    },
  },
  defaultVariants: { focusRing: "outside", fade: "none", stickToEnd: false },
});

type ScrollAreaProps = ComponentProps<typeof ScrollAreaPrimitive> & {
  showScrollToEnd?: boolean;
  scrollbars?: "vertical" | "horizontal" | "both";
  fade?: "none" | "vertical" | "horizontal" | "both";
  focusRing?: "outside" | "inset";
};

export function ScrollArea({
  showScrollToEnd = false,
  scrollbars = "vertical",
  fade = "none",
  focusRing = "outside",
  stickToEnd,
  className,
  children,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  ...props
}: ScrollAreaProps) {
  const slots = scrollArea({ fade, focusRing, stickToEnd: stickToEnd === true });
  const naming = { "aria-label": ariaLabel, "aria-labelledby": ariaLabelledBy };
  return (
    <ScrollAreaPrimitive
      className={(state) => {
        return slots.root({ className: resolveClassName(className, state) });
      }}
      stickToEnd={stickToEnd}
      {...props}
    >
      {(state) => {
        return (
          <>
            <ScrollAreaViewport
              role={roleWhenNamed(naming, "region")}
              {...naming}
              className={slots.viewport()}
            >
              <ScrollAreaContent className={slots.content()}>
                {typeof children === "function" ? children(state) : children}
                {stickToEnd === true ? <span aria-hidden className={slots.end()} /> : null}
              </ScrollAreaContent>
            </ScrollAreaViewport>
            {scrollbars === "horizontal" ? null : <ScrollBar />}
            {scrollbars === "vertical" ? null : <ScrollBar orientation="horizontal" />}
            <ScrollAreaCorner />
            {showScrollToEnd ? <ScrollAreaScrollToEnd /> : null}
          </>
        );
      }}
    </ScrollAreaPrimitive>
  );
}
