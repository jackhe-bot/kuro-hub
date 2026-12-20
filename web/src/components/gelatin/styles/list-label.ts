import { tv } from "./tv";

export const listLabel = tv({
  base: "px-2 text-xs font-medium text-muted-foreground",
  variants: {
    size: { xs: "py-1", sm: "py-1", default: "py-1.5", lg: "py-1.5", xl: "py-1.5" },
    inset: { true: "ps-8" },
  },
  defaultVariants: { size: "default" },
});
