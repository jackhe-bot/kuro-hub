"use client";

import { useSizeMotion } from "@/components/gelatin/hooks/use-size-motion";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useRef } from "react";

import { stayOnFrameLoop, SYMBOL_ENTER, SYMBOL_VARIANTS } from "./rolling-number-motion";
import { rollingNumber } from "./rolling-number-variants";

type RollingNumberSymbolProps = {
  text: string;
  snap: boolean;
};

export function RollingNumberSymbol({ text, snap }: RollingNumberSymbolProps) {
  const box = useRef<HTMLSpanElement>(null);
  useSizeMotion(box, text, () => {
    return snap;
  });
  const slots = rollingNumber();
  return (
    <span ref={box} dir="rtl" className={slots.symbolBox()}>
      <AnimatePresence initial={false} mode="popLayout" custom={snap}>
        <m.span
          key={text}
          dir="ltr"
          data-slot="rolling-number-symbol"
          className={slots.symbol()}
          variants={SYMBOL_VARIANTS}
          initial={snap ? false : { opacity: 0 }}
          animate={SYMBOL_ENTER}
          exit="exit"
          onUpdate={stayOnFrameLoop}
        >
          {text}
        </m.span>
      </AnimatePresence>
    </span>
  );
}
