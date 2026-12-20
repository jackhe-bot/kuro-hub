"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, usePart } from "@ui-sdk/react/primitive";
import { ScrollAreaContent, ScrollAreaViewport } from "@ui-sdk/react/scroll-area";
import type { ComponentProps, ReactNode } from "react";

import { scroller } from "./scroller-primitive";

const scrollerContent = tv({
  slots: {
    viewport: [
      "-mx-1 -my-1.5 min-w-0 flex-1 scroll-px-14 [scrollbar-width:none] overflow-y-hidden! px-1 py-1.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&::-webkit-scrollbar]:hidden",
      "scroll-fade-x scroll-fade-14 scroll-fade-clear-62 group-has-data-keep-visible/scroller:scroll-fade-6 group-has-data-keep-visible/scroller:scroll-fade-clear-0",
      "has-[[data-slot=scroller-row]:not([data-placed])]:snap-x has-[[data-slot=scroller-row]:not([data-placed])]:snap-mandatory",
    ],
    content: "w-max min-w-full",
    row: "flex w-full data-drag-scroll:cursor-grab data-dragging:cursor-grabbing data-dragging:select-none not-data-placed:[&_:is([aria-selected=true],[aria-pressed=true],[aria-current]:not([aria-current=false]))]:snap-end",
  },
  variants: {
    snap: {
      true: {
        viewport: "snap-x snap-mandatory overscroll-x-contain pointer-fine:overscroll-x-none",
        row: "*:snap-start",
      },
      false: {},
    },
  },
  defaultVariants: { snap: false },
});

type ScrollerContentProps = Omit<PartProps<"div", { dragScroll: boolean }>, "children"> & {
  children?: ReactNode;
  viewportProps?: Omit<ComponentProps<typeof ScrollAreaViewport>, "children">;
  snap?: boolean;
};

export function ScrollerContent({
  className,
  children,
  viewportProps,
  snap = false,
  ...props
}: ScrollerContentProps) {
  const slots = scrollerContent({ snap });
  const name = viewportProps?.["aria-label"];
  const label = usePart(scroller, "label", {}, { hidden: true, children: name }, "span");
  const row = usePart(
    scroller,
    "row",
    {},
    {
      className: (state) => {
        return slots.row({ className: resolveClassName(className, state) });
      },
      render: (rowProps) => {
        return (
          <>
            {name === undefined ? null : label}
            <ScrollAreaViewport tabIndex={-1} className={slots.viewport()} {...viewportProps}>
              <ScrollAreaContent className={slots.content()}>
                <div {...rowProps}>{children}</div>
              </ScrollAreaContent>
            </ScrollAreaViewport>
          </>
        );
      },
      ...props,
    },
    "div",
  );
  return row ?? children;
}
