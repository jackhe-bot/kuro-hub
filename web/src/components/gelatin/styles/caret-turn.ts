import { tv } from "./tv";

export const caretTurn = tv({
  base: "transition-transform duration-(--duration-fast) ease-(--ease-out-strong)",
  variants: {
    open: {
      parent: "[[data-open]>&]:rotate-180",
      custom: "",
    },
  },
  defaultVariants: { open: "parent" },
});
