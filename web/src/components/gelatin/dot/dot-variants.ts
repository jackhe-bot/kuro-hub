import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

export const dotVariants = tv({
  base: "relative inline-block shrink-0 rounded-full align-middle transition-colors duration-(--duration-hover) ease-(--ease-hover)",
  variants: {
    variant: {
      default: "bg-foreground",
      muted: "bg-muted-foreground",
      ring: "bg-ring",
    },
    tone: {
      neutral: "",
      success: "bg-success",
      warning: "bg-warning",
      info: "bg-info",
      destructive: "bg-destructive",
    },
    size: {
      sm: "size-1.5",
      default: "size-2",
    },
    pulse: {
      true: "after:pointer-events-none after:absolute after:inset-0 after:animate-ping after:rounded-[inherit] after:bg-inherit after:opacity-60 after:[animation-duration:1.5s]",
      false: "",
    },
  },
  defaultVariants: { variant: "default", tone: "neutral", size: "default", pulse: false },
});

export type DotVariantProps = VariantProps<typeof dotVariants>;
