import { tv } from "./tv";

export const listEmpty = tv({
  base: "px-2 text-center text-sm text-muted-foreground not-data-empty:hidden",
  variants: { compact: { true: "py-4", false: "py-6" } },
  defaultVariants: { compact: false },
});
