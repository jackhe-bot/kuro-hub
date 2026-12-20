import type { Bezier, MotionTokens } from "@/components/gelatin/styles/motion-tokens";

import type { TextMotion } from "./swap-motion";

export type TextMorphContext = Readonly<{ rtl: boolean; tokens: MotionTokens }>;

export type TextMorphLook = Readonly<{
  slide: (tokens: MotionTokens) => Readonly<{ duration: number; ease: Bezier }>;
  enter: (context: TextMorphContext) => TextMotion;
  exit: (context: TextMorphContext) => TextMotion;
  exitLine?: boolean;
  stagger?: number;
  staggerSteps?: number;
}>;

export function defineTextMorphLook(look: TextMorphLook): TextMorphLook {
  return look;
}
