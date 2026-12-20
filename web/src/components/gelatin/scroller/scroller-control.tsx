"use client";

import { Button, type ButtonProps } from "@/components/gelatin/button/button";
import { useMessages } from "@/components/gelatin/controls/messages";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react/ssr";
import { usePart } from "@ui-sdk/react/primitive";

import { scrollerMessages } from "./scroller-messages";
import { scroller, type ScrollerSide } from "./scroller-primitive";

const scrollerControl = tv({
  slots: {
    edge: "pointer-events-none z-1 flex items-center rounded-[inherit]",
    button:
      "pointer-events-none relative transition-[opacity,scale] pointer-coarse:hidden [&_svg]:rtl:-scale-x-100",
  },
  variants: {
    side: {
      start: {
        edge: "justify-start ps-0.5",
        button:
          "group-data-overflow-x/scroller:group-not-data-at-x-start/scroller:pointer-events-auto group-data-overflow-x/scroller:group-not-data-at-x-start/scroller:opacity-100",
      },
      end: {
        edge: "justify-end pe-0.5",
        button:
          "group-data-overflow-x/scroller:group-not-data-at-x-end/scroller:pointer-events-auto group-data-overflow-x/scroller:group-not-data-at-x-end/scroller:opacity-100",
      },
    },
    keepVisible: {
      true: { edge: "relative shrink-0", button: "opacity-40" },
      false: {
        edge: "absolute inset-y-0 w-[min(3.5rem,33%)]",
        button: "opacity-0",
      },
    },
    rounded: {
      default: {},
      full: { button: "rounded-full" },
    },
  },
  compoundVariants: [
    { side: "start", keepVisible: true, className: { edge: "order-first" } },
    { side: "start", keepVisible: false, className: { edge: "start-0" } },
    { side: "end", keepVisible: false, className: { edge: "end-0" } },
  ],
  defaultVariants: { keepVisible: false, rounded: "default" },
});

export type ScrollerControlProps = Omit<ButtonProps, "variant" | "size"> & {
  variant?: "ghost" | "media";
  side: ScrollerSide;
  keepVisible?: boolean;
  rounded?: "default" | "full";
};

export function ScrollerControl({
  side,
  keepVisible = false,
  rounded,
  variant = "ghost",
  className,
  children,
  ...props
}: ScrollerControlProps) {
  const messages = useMessages("scroller", scrollerMessages);
  const slots = scrollerControl({ side, keepVisible, rounded });
  const Icon = side === "start" ? CaretLeftIcon : CaretRightIcon;
  return usePart(
    scroller,
    side === "start" ? "previous" : "next",
    {},
    {
      className: slots.edge(),
      children: (
        <Button
          data-keep-visible={keepVisible ? "" : undefined}
          variant={variant}
          size="icon-sm"
          tabIndex={-1}
          aria-label={side === "start" ? messages.previous : messages.next}
          className={(state) => {
            return slots.button({
              className: resolveClassName(className, state),
            });
          }}
          {...props}
        >
          {children ?? <Icon aria-hidden />}
        </Button>
      ),
    },
    "div",
  );
}
