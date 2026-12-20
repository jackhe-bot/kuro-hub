"use client";

import { setRefs } from "@/components/gelatin/hooks/set-refs";
import { useOnce } from "@/components/gelatin/hooks/use-once";
import { usePushOnChange } from "@/components/gelatin/hooks/use-push-on-change";
import { MOTION_TOKENS } from "@/components/gelatin/styles/motion-tokens";
import { observeSize } from "@/components/gelatin/styles/observe-size";
import { animate, useMotionValue, usePresence } from "motion/react";
import { type ComponentProps, useRef } from "react";

import type { RollingCell } from "./rolling-number-cells";
import { RollingNumberDigit } from "./rolling-number-digit";
import { COLUMN_CLOCK, DIGIT_CLOCK, type RollingCellMotion } from "./rolling-number-motion";
import type { RollingStore } from "./rolling-number-store";
import { RollingNumberSymbol } from "./rolling-number-symbol";
import { rollingNumber } from "./rolling-number-variants";

type RollingNumberCellProps = Omit<
  ComponentProps<"span">,
  "cell" | "glyphs" | "store" | "motion" | "enters" | "children" | "style"
> & {
  cell: RollingCell;
  glyphs: readonly string[];
  store: RollingStore;
  motion: RollingCellMotion;
  enters: boolean;
};

function slideOf(counter: boolean) {
  const clock = counter ? COLUMN_CLOCK : DIGIT_CLOCK;
  return { duration: clock.duration / 1000, ease: clock.ease };
}

const SHUT = { width: 0, opacity: 0 } as const;

function open(box: HTMLElement, to: number, counter: boolean, from?: number) {
  animate(
    box,
    {
      width: from === undefined ? `${String(to)}px` : [`${String(from)}px`, `${String(to)}px`],
      opacity: 1,
    },
    {
      ...slideOf(counter),
      opacity: { duration: MOTION_TOKENS.fade, ease: "easeOut" },
      onComplete: () => {
        box.style.removeProperty("width");
      },
    },
  );
}

export function RollingNumberCell({
  cell,
  glyphs,
  store,
  motion,
  enters,
  className,
  ref,
  ...props
}: RollingNumberCellProps) {
  const [present, safeToRemove] = usePresence();
  const mountStyle = useOnce(() => {
    return enters && !motion.snap ? SHUT : undefined;
  });
  const size = useMotionValue(0);
  const box = useRef<HTMLSpanElement>(null);
  usePushOnChange([present], () => {
    const element = box.current;
    if (element === null) {
      return;
    }
    const resting = element.style.width === "";
    if (present) {
      open(element, size.get(), motion.counter);
      return;
    }
    if (motion.snap || size.get() === 0) {
      queueMicrotask(safeToRemove);
      return;
    }
    animate(
      element,
      { width: resting ? [`${String(size.get())}px`, "0px"] : "0px", opacity: 0 },
      {
        ...slideOf(motion.counter),
        opacity: { duration: MOTION_TOKENS.fadeExit, ease: "easeOut" },
        onComplete: safeToRemove,
      },
    );
  });
  const slots = rollingNumber();
  return (
    <span
      dir="rtl"
      data-slot="rolling-number-cell"
      className={slots.cell({ className })}
      style={mountStyle}
      ref={(node: HTMLSpanElement | null) => {
        return setRefs(
          node,
          (element) => {
            const content = element?.firstElementChild;
            if (element === null || content === null || content === undefined) {
              return undefined;
            }
            return observeSize(
              content,
              (entries) => {
                const inline = entries.at(-1)?.borderBoxSize[0]?.inlineSize ?? 0;
                const first = size.get() === 0;
                size.set(inline);
                if (first && inline > 0 && element.style.width === "0px") {
                  open(element, inline, motion.counter, 0);
                }
              },
              { box: "border-box" },
            );
          },
          box,
          ref,
        );
      }}
      {...props}
    >
      {cell.digit === null ? (
        <RollingNumberSymbol text={cell.text} snap={motion.snap} />
      ) : (
        <RollingNumberDigit cellKey={cell.key} glyphs={glyphs} store={store} />
      )}
    </span>
  );
}
