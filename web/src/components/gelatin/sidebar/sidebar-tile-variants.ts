import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

export const sidebarTileVariants = tv({
  base: "relative flex shrink-0 items-center justify-center font-semibold select-none [&>svg]:pointer-events-none [&>svg]:shrink-0",
  variants: {
    tone: {
      neutral: "border border-border bg-background text-foreground shadow-xs",
      ink: "bg-foreground text-background",
      primary: "bg-primary text-primary-foreground",
      "hue-1": "bg-(--hue-1) text-background",
      "hue-2": "bg-(--hue-2) text-background",
      "hue-3": "bg-(--hue-3) text-background",
      "hue-4": "bg-(--hue-4) text-background",
      "hue-5": "bg-(--hue-5) text-background",
      info: "bg-info text-background",
      success: "bg-success text-background",
      warning: "bg-warning text-background",
      destructive: "bg-destructive text-background",
    },
    fill: { solid: "", soft: "" },
    appearance: { default: "", native: "" },
    size: {
      xs: "size-4 rounded-[calc(var(--radius)/3)] text-[0.625rem] leading-none [&>svg]:size-2.5",
      sm: "size-5 rounded-[calc(var(--radius-sm)-1px)] text-xs leading-none [&>svg]:size-3",
      default: "size-8 rounded-md text-sm [&>svg]:size-4.5",
    },
  },
  compoundVariants: [
    {
      appearance: "native",
      tone: "neutral",
      class: "border-transparent bg-muted shadow-none",
    },
    {
      appearance: "native",
      size: "default",
      class: "rounded-lg",
    },
    { fill: "soft", tone: "hue-1", class: "bg-(--hue-1)/16 text-(--hue-1)" },
    { fill: "soft", tone: "hue-2", class: "bg-(--hue-2)/16 text-(--hue-2)" },
    { fill: "soft", tone: "hue-3", class: "bg-(--hue-3)/16 text-(--hue-3)" },
    { fill: "soft", tone: "hue-4", class: "bg-(--hue-4)/16 text-(--hue-4)" },
    { fill: "soft", tone: "hue-5", class: "bg-(--hue-5)/16 text-(--hue-5)" },
    { fill: "soft", tone: "info", class: "bg-info/16 text-info" },
    { fill: "soft", tone: "success", class: "bg-success/16 text-success" },
    { fill: "soft", tone: "warning", class: "bg-warning/16 text-warning" },
    { fill: "soft", tone: "destructive", class: "bg-destructive/16 text-destructive" },
  ],
  defaultVariants: { tone: "neutral", size: "default", fill: "solid", appearance: "default" },
});

export type SidebarTileTone = NonNullable<VariantProps<typeof sidebarTileVariants>["tone"]>;
export type SidebarTileSize = NonNullable<VariantProps<typeof sidebarTileVariants>["size"]>;
export type SidebarTileFill = NonNullable<VariantProps<typeof sidebarTileVariants>["fill"]>;
