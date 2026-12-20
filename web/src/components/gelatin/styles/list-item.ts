import { tv } from "./tv";

export const listItem = tv({
  base: [
    "relative flex w-full cursor-pointer items-center gap-2 outline-hidden select-none data-disabled:cursor-default",
    "data-highlighted:bg-accent data-highlighted:text-accent-foreground",
    "data-disabled:pointer-events-none data-disabled:opacity-50",
    "in-data-[presentation=sheet]:min-h-11",
    "in-data-has-icons:not-data-has-icon:ps-8",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
  ],
  variants: {
    indicator: { end: "ps-2 pe-8", start: "ps-8 pe-2", none: "px-2" },
    destructive: {
      true: "text-destructive data-highlighted:bg-destructive/10 data-highlighted:text-destructive dark:data-highlighted:bg-destructive/20 [&_svg:not([class*='text-'])]:text-destructive",
    },
    size: {
      xs: "py-1 text-xs",
      sm: "py-1 text-sm",
      default: "py-1.5 text-sm",
      lg: "py-2 text-sm",
      xl: "py-2.5 text-base",
    },
    appearance: {
      default: "rounded-sm",
      native: "rounded-lg",
    },
  },
  defaultVariants: { indicator: "end", size: "default", appearance: "default" },
});
