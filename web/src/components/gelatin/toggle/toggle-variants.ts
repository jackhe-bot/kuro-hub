import { controlSize } from "@/components/gelatin/styles/control-size";
import { focusRing } from "@/components/gelatin/styles/focus-ring";
import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

export const toggleVariants = tv({
  base: [
    "hit-area relative inline-flex cursor-pointer items-center justify-center gap-2 font-medium whitespace-nowrap",
    "transition-[color,background-color,box-shadow,scale] duration-(--duration-fast) ease-(--ease-out-strong)",
    "hover:bg-muted hover:text-muted-foreground active:scale-[0.97]",
    "data-pressed:bg-accent data-pressed:text-accent-foreground",
    "data-disabled:pointer-events-none data-disabled:opacity-50",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0",
    focusRing(),
  ],
  variants: {
    variant: {
      default: "bg-transparent",
      outline:
        "border border-input bg-field shadow-xs hover:bg-accent hover:text-accent-foreground",
    },
    size: {
      xs: [controlSize({ size: "xs" }), "min-w-6 px-1"],
      sm: [controlSize({ size: "sm" }), "min-w-8 px-1.5"],
      default: [controlSize({ size: "default" }), "min-w-9 px-2"],
      lg: [controlSize({ size: "lg" }), "min-w-10 px-2.5"],
      xl: [controlSize({ size: "xl" }), "min-w-11 px-3"],
    },
    appearance: {
      default: "rounded-md",
      native: "rounded-full radius-picked:rounded-md",
    },
    rounded: {
      default: "",
      full: "",
    },
  },
  compoundVariants: [
    {
      appearance: "native",
      variant: "outline",
      className: "border-transparent bg-muted shadow-none hover:bg-accent",
    },
    { rounded: "full", className: "rounded-full" },
  ],
  defaultVariants: {
    variant: "default",
    size: "default",
    appearance: "default",
    rounded: "default",
  },
});

export type ToggleVariantProps = VariantProps<typeof toggleVariants>;
