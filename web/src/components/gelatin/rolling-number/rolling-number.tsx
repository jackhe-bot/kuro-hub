"use client";

import { setRefs } from "@/components/gelatin/hooks/set-refs";
import { useOnce } from "@/components/gelatin/hooks/use-once";
import { usePageLocale } from "@/components/gelatin/hooks/use-page-locale";
import { usePushOnChange } from "@/components/gelatin/hooks/use-push-on-change";
import { numberFormatter } from "@ui-sdk/core/number";
import type { ReadonlyAtom } from "@xstate/store";
import { useSelector } from "@xstate/store-react";
import { domAnimation, LazyMotion } from "motion/react";
import type { ComponentProps } from "react";

import { digitGlyphs, type RollingTrend } from "./rolling-number-cells";
import { RollingNumberRun } from "./rolling-number-run";
import {
  createRollingStore,
  type RollingLayout,
  type RollingMotion,
  type RollingNumberSource,
} from "./rolling-number-store";
import { rollingNumber } from "./rolling-number-variants";

export type { RollingMotion, RollingNumberSource } from "./rolling-number-store";

type RollingNumberProps = Omit<ComponentProps<"span">, "children"> & {
  value: number | bigint | RollingNumberSource;
  locale?: string;
  format?: Intl.NumberFormatOptions;
  trend?: RollingTrend;
  snap?: "never" | "fast" | "always";
  stagger?: number;
  motion?: RollingMotion;
  restart?: ReadonlyAtom<unknown>;
};

function sameLayout(last: RollingLayout | undefined, next: RollingLayout) {
  return last?.key === next.key;
}

export function RollingNumber({
  value,
  locale: localeProp,
  format,
  trend = "auto",
  snap = "never",
  stagger = 0,
  motion = "panel",
  restart,
  className,
  ref,
  ...props
}: RollingNumberProps) {
  const locale = usePageLocale(localeProp, { fallback: "en-US" });
  const formatter = numberFormatter(locale, format);
  const glyphs = digitGlyphs(formatter, locale);
  const source = typeof value === "object" ? value : null;
  const store = useOnce(() => {
    return createRollingStore(
      typeof value === "object" ? value.get() : value,
      { format: formatter, glyphs },
      { trend, snap, stagger, motion },
    );
  });
  const layout = useSelector(
    store,
    (snapshot) => {
      return snapshot.context.layout;
    },
    sameLayout,
  );
  const snapped = useSelector(store, (snapshot) => {
    return snapshot.context.snapped;
  });
  usePushOnChange([store, source ?? value, formatter, glyphs, trend, snap, stagger, motion], () => {
    store.trigger.synced({
      value: typeof value === "object" ? value.get() : value,
      format: formatter,
      glyphs,
      options: { trend, snap, stagger, motion },
      at: performance.now(),
    });
  });
  const slots = rollingNumber();
  const cellMotion = { snap: snap === "always" || snapped, counter: motion === "counter" };
  return (
    <span
      data-slot="rolling-number"
      className={slots.root({ className })}
      ref={(node: HTMLSpanElement | null) => {
        return setRefs(
          node,
          () => {
            if (source === null) {
              return undefined;
            }
            store.trigger.changed({ value: source.get(), at: performance.now() });
            const watchRestart = restart?.subscribe(() => {
              store.trigger.jumped({ value: source.get(), at: performance.now() });
            });
            const watch = source.subscribe((next) => {
              store.trigger.changed({ value: next, at: performance.now() });
            });
            return () => {
              watch.unsubscribe();
              watchRestart?.unsubscribe();
            };
          },
          ref,
        );
      }}
      {...props}
    >
      <LazyMotion features={domAnimation}>
        <span className={slots.row()}>
          <RollingNumberRun
            cells={layout.before}
            glyphs={layout.glyphs}
            store={store}
            motion={cellMotion}
            entering={layout.entering}
          />
          <span dir="ltr">
            <RollingNumberRun
              cells={layout.number}
              glyphs={layout.glyphs}
              store={store}
              motion={cellMotion}
              entering={layout.entering}
            />
          </span>
          <RollingNumberRun
            cells={layout.after}
            glyphs={layout.glyphs}
            store={store}
            motion={cellMotion}
            entering={layout.entering}
          />
        </span>
      </LazyMotion>
    </span>
  );
}
