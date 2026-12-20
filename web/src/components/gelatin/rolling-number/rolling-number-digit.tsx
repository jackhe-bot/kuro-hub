"use client";

import { setRefs } from "@/components/gelatin/hooks/set-refs";
import { useOnce } from "@/components/gelatin/hooks/use-once";
import { wrap } from "@ui-sdk/core/number";
import type { ComponentProps } from "react";

import { stripText } from "./rolling-number-cells";
import { playRoll } from "./rolling-number-roll";
import type { DigitRoll, RollingStore } from "./rolling-number-store";
import { rollingNumber } from "./rolling-number-variants";

type RollingNumberDigitProps = Omit<
  ComponentProps<"span">,
  "cellKey" | "glyphs" | "store" | "children"
> & {
  cellKey: string;
  glyphs: readonly string[];
  store: RollingStore;
};

function firstGlyph(roll: DigitRoll | undefined, glyphs: readonly string[]) {
  if (roll === undefined) {
    return glyphs[0] ?? "0";
  }
  if (roll.from === roll.to) {
    return roll.glyph;
  }
  return glyphs[wrap(Math.round(roll.from), 0, 10)] ?? roll.glyph;
}

export function RollingNumberDigit({
  cellKey,
  glyphs,
  store,
  className,
  ref,
  ...props
}: RollingNumberDigitProps) {
  const mountGlyph = useOnce(() => {
    return firstGlyph(store.get().context.rolls[cellKey], glyphs);
  });
  const slots = rollingNumber();
  return (
    <span
      dir="ltr"
      data-slot="rolling-number-digit"
      className={slots.digit({ className })}
      ref={(node: HTMLSpanElement | null) => {
        return setRefs(
          node,
          (column) => {
            const strip = column?.lastElementChild;
            const text = column?.firstElementChild?.firstChild;
            if (column === null || !(strip instanceof HTMLElement) || !(text instanceof Text)) {
              return undefined;
            }
            const parts = { column, strip, text };
            const first = store.get().context.rolls[cellKey];
            let running = first === undefined ? [] : playRoll(first, parts, []);
            const watch = store
              .select((context) => {
                return context.rolls[cellKey];
              })
              .subscribe((roll) => {
                if (roll !== undefined) {
                  running = playRoll(roll, parts, running);
                }
              });
            return () => {
              watch.unsubscribe();
              for (const animation of running) {
                animation.cancel();
              }
            };
          },
          ref,
        );
      }}
      {...props}
    >
      <span className={slots.resting()}>{mountGlyph}</span>
      <span aria-hidden data-glyph={stripText(glyphs)} className={slots.strip()} />
    </span>
  );
}
