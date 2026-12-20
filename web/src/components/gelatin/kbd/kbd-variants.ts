import { keyCap } from "@/components/gelatin/styles/key-cap";
import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

export const kbdVariants = tv({
  extend: keyCap,
  variants: {
    variant: {
      default: "",
      ghost: "h-auto min-w-0 bg-transparent px-0 font-mono text-[11px] font-normal",
    },
    size: {
      default: "",
      lg: "h-6 min-w-6 px-1.5 text-sm [&_svg:not([class*='size-'])]:size-3.5",
    },
  },
  defaultVariants: { variant: "default", size: "default" },
});

export type KbdVariantProps = VariantProps<typeof kbdVariants>;
