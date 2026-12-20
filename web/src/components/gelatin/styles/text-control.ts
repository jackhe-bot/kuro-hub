import { focusRing } from "./focus-ring";
import { tv } from "./tv";

export const textControl = tv({
  base: [
    "w-full min-w-0 border text-sm",
    "transition-[color,background-color,border-color,box-shadow] duration-(--duration-hover) ease-(--ease-hover)",
    "selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground",
    "data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-disabled:opacity-50",
    focusRing(),
  ],
  variants: {
    size: {
      xs: "px-2",
      sm: "px-2.5",
      default: "px-3",
      lg: "px-3.5",
      xl: "px-4",
    },
    appearance: {
      default: "rounded-md border-input bg-field shadow-xs",
      native:
        "border-transparent bg-muted hover:bg-accent focus-visible:bg-background aria-invalid:border-transparent aria-invalid:bg-destructive-soft",
    },
    lines: { one: "", many: "" },
  },
  compoundVariants: [
    { appearance: "native", lines: "one", className: "rounded-full radius-picked:rounded-md" },
    { appearance: "native", lines: "many", className: "rounded-xl" },
    { appearance: "native", lines: "one", size: "xs", className: "px-2.5" },
    { appearance: "native", lines: "one", size: "sm", className: "px-3" },
    { appearance: "native", lines: "one", size: "default", className: "px-4" },
    { appearance: "native", lines: "one", size: "lg", className: "px-4.5" },
    { appearance: "native", lines: "one", size: "xl", className: "px-5" },
  ],
  defaultVariants: { size: "default", appearance: "default", lines: "one" },
});
