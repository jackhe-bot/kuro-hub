import { focusOutline } from "@/components/gelatin/styles/focus-ring";
import { glass } from "@/components/gelatin/styles/glass";
import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

export const badgeVariants = tv({
  extend: focusOutline,
  base: [
    "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-[color,background-color,box-shadow]",
    "has-data-[icon=inline-end]:pe-1.5 has-data-[icon=inline-start]:ps-1.5",
    "*:data-[slot=spinner]:size-3 [&>svg]:pointer-events-none [&>svg:not([class*='size-'])]:size-3",
    "[:is(a,button)&]:hit-area [:is(a,button)&]:cursor-pointer [:is(a,button)&]:overflow-visible",
  ],
  variants: {
    variant: {
      default:
        "bg-primary text-primary-foreground [:is(a,button)&]:hover:bg-primary/90 [:is(a,button)&]:active:bg-primary/85",
      secondary:
        "bg-secondary text-secondary-foreground [:is(a,button)&]:hover:bg-secondary/90 [:is(a,button)&]:active:bg-secondary/80",
      destructive:
        "bg-destructive text-destructive-foreground focus-visible:ring-destructive/20 dark:bg-destructive/60 dark:focus-visible:ring-destructive/40 [:is(a,button)&]:hover:bg-destructive/90",
      outline:
        "border-border text-foreground [:is(a,button)&]:hover:bg-accent [:is(a,button)&]:hover:text-accent-foreground",
      ghost:
        "text-foreground [:is(a,button)&]:hover:bg-accent [:is(a,button)&]:hover:text-accent-foreground",
      link: "text-primary underline-offset-4 [:is(a,button)&]:hover:underline",
      success: "bg-success-soft text-success-soft-foreground [:is(a,button)&]:hover:bg-success/20",
      warning: "bg-warning-soft text-warning-soft-foreground [:is(a,button)&]:hover:bg-warning/20",
      info: "bg-info-soft text-info-soft-foreground [:is(a,button)&]:hover:bg-info/20",
      dashed:
        "border-dashed border-muted-foreground/60 text-foreground [:is(a,button)&]:hover:bg-accent",
      media: [glass({ tone: "dark" }), "tabular-nums [:not(a,button)&]:pointer-events-none"],
    },
    size: {
      default: "",
      lg: "h-6 px-2.5 text-sm has-data-[icon=inline-end]:pe-2 has-data-[icon=inline-start]:ps-2 *:data-[slot=spinner]:size-3.5 [&>svg:not([class*='size-'])]:size-3.5",
    },
    appearance: { default: "", native: "" },
    rounded: { full: "", default: "" },
  },
  compoundVariants: [
    { appearance: "default", rounded: "full", className: "rounded-full radius-picked:rounded-sm" },
    { appearance: "native", rounded: "full", className: "rounded-md" },
    { rounded: "default", className: "rounded-sm" },
    {
      appearance: "native",
      variant: ["outline", "dashed"],
      className: "border-transparent bg-muted [:is(a,button)&]:hover:bg-accent",
    },
    {
      appearance: "native",
      variant: "destructive",
      className:
        "bg-destructive-soft text-destructive-soft-foreground dark:bg-destructive-soft [:is(a,button)&]:hover:bg-destructive/20",
    },
  ],
  defaultVariants: { variant: "default", appearance: "default", size: "default", rounded: "full" },
});

export type BadgeVariantProps = VariantProps<typeof badgeVariants>;
