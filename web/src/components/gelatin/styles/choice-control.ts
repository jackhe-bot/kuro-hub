import { focusRing } from "./focus-ring";
import { tv } from "./tv";

export const choiceControl = tv({
  base: [
    "inline-grid shrink-0 cursor-pointer place-content-center border text-primary-foreground",
    "[transition:background-color_var(--duration-hover)_var(--ease-hover),border-color_var(--duration-hover)_var(--ease-hover),box-shadow_var(--duration-hover)_var(--ease-hover),scale_var(--duration-press)_var(--ease-out-strong)]",
    "active:not-data-disabled:not-data-readonly:scale-90",
    "data-checked:shadow-sheen data-checked:inset-shadow-none",
    "data-disabled:cursor-not-allowed data-disabled:opacity-50",
    focusRing(),
    "hit-area",
  ],
  variants: {
    size: {
      sm: "size-3.5",
      default: "size-4",
      lg: "size-5",
    },
    appearance: {
      default: "border-input bg-field shadow-xs inset-shadow-xs",
      native: "border-transparent bg-input hover:bg-input/80 dark:bg-input/70",
    },
  },
  defaultVariants: { size: "default", appearance: "default" },
});

export const choiceIndicator = tv({
  base: [
    "grid place-content-center transition-[opacity,scale] duration-(--duration-fade) ease-(--ease-fade)",
    "data-ending-style:scale-60 data-ending-style:opacity-0 data-ending-style:duration-75 data-starting-style:scale-60 data-starting-style:opacity-0",
  ],
});
