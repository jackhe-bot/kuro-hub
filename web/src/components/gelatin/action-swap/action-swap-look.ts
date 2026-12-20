import { defineTextMorphLook } from "@/components/gelatin/text-engine/text-morph-look";
import { MOTION_STAGGER } from "@/components/gelatin/styles/motion-tokens";

const ACTION_SWAP_LETTER = { rise: 4, lift: 3, blur: 4 } as const;

export const ACTION_SWAP_LOOK = defineTextMorphLook({
  stagger: MOTION_STAGGER.exit,
  staggerSteps: 6,
  slide: (tokens) => {
    return { duration: tokens.panel, ease: tokens.easePanel };
  },
  enter: ({ tokens }) => {
    return {
      keyframes: {
        opacity: [0, 1],
        transform: [`translateY(${String(ACTION_SWAP_LETTER.rise)}px)`, "translateY(0px)"],
        filter: [`blur(${String(ACTION_SWAP_LETTER.blur)}px)`, "blur(0px)"],
      },
      timing: { duration: tokens.indicator, ease: tokens.easeOut },
    };
  },
  exit: ({ tokens }) => {
    return {
      keyframes: {
        opacity: [1, 0],
        transform: ["translateY(0px)", `translateY(${String(-ACTION_SWAP_LETTER.lift)}px)`],
        filter: ["blur(0px)", `blur(${String(ACTION_SWAP_LETTER.blur)}px)`],
      },
      timing: { duration: tokens.fade, ease: tokens.easeOut },
    };
  },
});
