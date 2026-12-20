import { choiceControl } from "./choice-control";
import { tv } from "./tv";

export const checkboxControl = tv({
  extend: choiceControl,
  base: "data-checked:border-primary data-checked:bg-primary data-indeterminate:border-primary data-indeterminate:bg-primary data-indeterminate:shadow-sheen data-indeterminate:inset-shadow-none",
  variants: {
    size: {
      sm: "rounded-[3px] [--check-mark:0.625rem]",
      default: "rounded-[4px] [--check-mark:0.75rem] radius-picked:rounded-[calc(var(--radius)/3)]",
      lg: "rounded-[5px] [--check-mark:0.875rem]",
    },
  },
});
