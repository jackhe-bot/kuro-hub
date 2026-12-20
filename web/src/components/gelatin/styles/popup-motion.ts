import { tv } from "./tv";

export const popupMotion = tv({
  base: "origin-(--transform-origin) transition-[opacity,scale,transform] duration-(--duration-popup) ease-(--ease-popup) data-instant:transition-none",
  variants: {
    motion: {
      scale:
        "data-ending-style:scale-96 data-ending-style:opacity-0 data-ending-style:duration-(--duration-popup-exit) data-ending-style:ease-(--ease-popup-exit) data-starting-style:scale-96 data-starting-style:opacity-0",
      none: "not-data-[presentation=sheet]:transition-none",
    },
  },
  defaultVariants: { motion: "scale" },
});
