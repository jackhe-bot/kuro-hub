import { tv } from "./tv";

export const modalBackdrop = tv({
  base: "fixed inset-0 z-50 bg-overlay data-nested:bg-transparent",
  variants: {
    motion: {
      fade: "transition-opacity duration-(--duration-overlay) ease-(--ease-overlay) data-ending-style:opacity-0 data-ending-style:duration-(--duration-overlay-exit) data-ending-style:ease-(--ease-overlay-exit) data-starting-style:opacity-0 [&:has(+[data-slot=dialog-content][data-presentation=sheet],+[data-slot=dialog-viewport]>[data-slot=dialog-content][data-presentation=sheet])]:transition-none",
      managed: "",
    },
  },
  defaultVariants: { motion: "fade" },
});
