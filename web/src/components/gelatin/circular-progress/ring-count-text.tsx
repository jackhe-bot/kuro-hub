"use client";

import { domAnimation, LazyMotion, m, type MotionValue } from "motion/react";

type RingCountTextProps = Readonly<{
  text: MotionValue<string>;
}>;

export function RingCountText({ text }: RingCountTextProps) {
  return (
    <LazyMotion features={domAnimation}>
      <m.span>{text}</m.span>
    </LazyMotion>
  );
}
