import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

export const separatorVariants = tv({
  base: "relative shrink-0 overflow-hidden",
  variants: {
    orientation: { horizontal: "w-full", vertical: "self-stretch" },
    variant: { solid: "bg-current", dashed: "", dotted: "", double: "", fade: "" },
    tone: {
      default: "text-border",
      muted: "text-muted-foreground",
      primary: "text-primary",
      success: "text-success",
      warning: "text-warning",
      destructive: "text-destructive",
      info: "text-info",
    },
  },
  compoundVariants: [
    { orientation: "horizontal", variant: ["solid", "fade"], class: "h-px" },
    { orientation: "vertical", variant: ["solid", "fade"], class: "w-px" },
    { orientation: "horizontal", variant: ["dashed", "dotted"], class: "h-0.5" },
    { orientation: "vertical", variant: ["dashed", "dotted"], class: "w-0.5" },
    { orientation: "horizontal", variant: "double", class: "h-0.75 border-y border-current" },
    { orientation: "vertical", variant: "double", class: "w-0.75 border-x border-current" },
    {
      orientation: "horizontal",
      variant: "dashed",
      class:
        "[background-image:repeating-linear-gradient(to_right,currentColor_0_6px,transparent_6px_10px)]",
    },
    {
      orientation: "vertical",
      variant: "dashed",
      class:
        "[background-image:repeating-linear-gradient(to_bottom,currentColor_0_6px,transparent_6px_10px)]",
    },
    {
      orientation: "horizontal",
      variant: "dotted",
      class:
        "[background-image:radial-gradient(circle_closest-side,currentColor_98%,transparent)] [background-size:6px_2px] [background-repeat:repeat-x]",
    },
    {
      orientation: "vertical",
      variant: "dotted",
      class:
        "[background-image:radial-gradient(circle_closest-side,currentColor_98%,transparent)] [background-size:2px_6px] [background-repeat:repeat-y]",
    },
    {
      orientation: "horizontal",
      variant: "fade",
      class:
        "[background-image:linear-gradient(to_right,transparent,currentColor_30%_70%,transparent)]",
    },
    {
      orientation: "vertical",
      variant: "fade",
      class:
        "[background-image:linear-gradient(to_bottom,transparent,currentColor_30%_70%,transparent)]",
    },
  ],
  defaultVariants: { orientation: "horizontal", variant: "solid", tone: "default" },
});

export const separatorLabel = tv({
  slots: {
    root: "flex w-full shrink-0 items-center gap-3",
    half: "min-w-4 flex-1",
    label:
      "flex min-w-0 items-center gap-1.5 text-center text-xs text-balance text-muted-foreground",
  },
});

export type SeparatorVariantProps = VariantProps<typeof separatorVariants>;
