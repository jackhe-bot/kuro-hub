import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

export const sidebarCardVariants = tv({
  slots: {
    root: "relative sidebar-fold-open flex flex-col rounded-(--sidebar-card-radius) border border-sidebar-border bg-background p-(--sidebar-card-inset) shadow-xs",
    tile: "flex size-5.5 shrink-0 items-center justify-center rounded-[calc(var(--sidebar-card-radius)-0.75rem)] [&>svg]:size-3.5",
    head: "flex items-center gap-2",
    figure: "flex items-baseline gap-1.5",
    value:
      "text-2xl font-semibold tracking-tight whitespace-nowrap text-sidebar-foreground tabular-nums",
    of: "text-xs text-muted-foreground",
    link: "outline-none after:absolute after:inset-0 after:rounded-(--sidebar-card-radius) focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50",
  },
  variants: {
    inset: {
      default: { root: "[--sidebar-card-inset:0.75rem] [--sidebar-card-radius:var(--radius-xl)]" },
      compact: { root: "[--sidebar-card-inset:0.5rem] [--sidebar-card-radius:var(--radius-xl)]" },
      framed: {
        root: "[--sidebar-card-inset:0.375rem] [--sidebar-card-radius:calc(var(--radius-md)+min(var(--sidebar-card-inset)+1px,var(--radius-md)*999))]",
      },
    },
    appearance: {
      default: {},
      native: { root: "border-transparent bg-sidebar-accent shadow-none" },
    },
    tone: {
      info: { tile: "bg-info-soft text-info-soft-foreground" },
      success: { tile: "bg-success-soft text-success-soft-foreground" },
      warning: { tile: "bg-warning-soft text-warning-soft-foreground" },
      destructive: { tile: "bg-destructive/10 text-destructive" },
    },
  },
  defaultVariants: { inset: "default", tone: "info", appearance: "default" },
});

export const sidebarCardInner =
  "rounded-[calc(var(--sidebar-card-radius)-var(--sidebar-card-inset))]";

export type SidebarCardInset = NonNullable<VariantProps<typeof sidebarCardVariants>["inset"]>;
export type SidebarCardTone = NonNullable<VariantProps<typeof sidebarCardVariants>["tone"]>;
