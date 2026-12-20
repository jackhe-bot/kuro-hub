import { tv } from "./tv";

export const focusOutline = tv({
  base: "outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
});

export const focusRing = tv({
  extend: focusOutline,
  base: [
    "aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
    "data-invalid:border-destructive data-invalid:ring-destructive/20 dark:data-invalid:ring-destructive/40",
  ],
});
