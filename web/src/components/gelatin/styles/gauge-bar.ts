import { tv } from "./tv";

export const gaugeBar = tv({
  slots: {
    root: "grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2",
    label: "min-w-0 truncate text-sm font-medium",
    value: "col-start-2 text-sm text-muted-foreground tabular-nums",
    track: "relative col-span-full w-full overflow-hidden rounded-full",
    indicator:
      "h-full rounded-full transition-[width] duration-(--duration-slow) ease-(--ease-out-strong)",
  },
  variants: {
    appearance: {
      default: { track: "h-2" },
      native: { track: "h-1.5 bg-muted" },
    },
    tone: {
      default: {},
      success: { indicator: "bg-success" },
      warning: { indicator: "bg-warning" },
      destructive: { indicator: "bg-destructive" },
      info: { indicator: "bg-info" },
    },
  },
  compoundVariants: [
    {
      appearance: "default",
      tone: "default",
      className: { track: "bg-primary/20", indicator: "bg-primary" },
    },
    { appearance: "native", tone: "default", className: { indicator: "bg-foreground" } },
    { appearance: "default", tone: "success", className: { track: "bg-success/20" } },
    { appearance: "default", tone: "warning", className: { track: "bg-warning/20" } },
    { appearance: "default", tone: "destructive", className: { track: "bg-destructive/20" } },
    { appearance: "default", tone: "info", className: { track: "bg-info/20" } },
  ],
  defaultVariants: { appearance: "default", tone: "default" },
});

export type GaugeTone = "default" | "success" | "warning" | "destructive" | "info";
