import { gaugeBar } from "@/components/gelatin/styles/gauge-bar";
import { tv } from "@/components/gelatin/styles/tv";

export type RingTone =
  | "default"
  | "success"
  | "warning"
  | "destructive"
  | "info"
  | "muted"
  | "foreground"
  | "inverse";

export const circularRing = tv({
  slots: {
    root: "relative inline-grid max-w-full grid-cols-[auto_minmax(0,1fr)] items-center justify-start justify-items-start align-middle",
    track: "relative col-start-1 row-span-2 flex shrink-0 flex-col items-center",
    svg: "absolute inset-0 size-full overflow-visible",
    trackRing: "fill-none",
    indicator: "fill-none transition-[stroke] duration-(--duration-hover) ease-(--ease-hover)",
  },
  variants: {
    size: {
      xs: { root: "gap-x-1.5", track: "w-4" },
      sm: { root: "gap-x-2", track: "w-6" },
      default: { root: "gap-x-3", track: "w-10" },
      lg: { root: "gap-x-3", track: "w-16" },
      xl: { root: "gap-x-4", track: "w-24" },
    },
    variant: {
      full: { track: "aspect-square justify-center" },
      half: { track: "justify-end", svg: "rtl:-scale-x-100" },
    },
    appearance: {
      default: {},
      native: { trackRing: "stroke-muted" },
    },
    tone: {
      default: {},
      success: { indicator: "stroke-success" },
      warning: { indicator: "stroke-warning" },
      destructive: { indicator: "stroke-destructive" },
      info: { indicator: "stroke-info" },
      muted: { indicator: "stroke-muted-foreground" },
      foreground: { indicator: "stroke-foreground" },
      inverse: {
        indicator: "stroke-primary-foreground",
        trackRing: "stroke-primary-foreground/25",
      },
    },
  },
  compoundVariants: [
    { variant: "half", size: "xs", class: { track: "h-2.25" } },
    { variant: "half", size: "sm", class: { track: "h-3.5" } },
    { variant: "half", size: "default", class: { track: "h-5.5" } },
    { variant: "half", size: "lg", class: { track: "h-8.75" } },
    { variant: "half", size: "xl", class: { track: "h-13" } },
    {
      appearance: "default",
      tone: "default",
      class: { trackRing: "stroke-primary/20", indicator: "stroke-primary" },
    },
    { appearance: "native", tone: "default", class: { indicator: "stroke-foreground" } },
    { appearance: "default", tone: "success", class: { trackRing: "stroke-success/20" } },
    { appearance: "default", tone: "warning", class: { trackRing: "stroke-warning/20" } },
    { appearance: "default", tone: "destructive", class: { trackRing: "stroke-destructive/20" } },
    { appearance: "default", tone: "info", class: { trackRing: "stroke-info/20" } },
    { appearance: "default", tone: "muted", class: { trackRing: "stroke-muted-foreground/20" } },
    { appearance: "default", tone: "foreground", class: { trackRing: "stroke-foreground/10" } },
  ],
  defaultVariants: { size: "default", variant: "full", appearance: "default", tone: "default" },
});

export const ringText = tv({
  extend: gaugeBar,
  slots: {
    value: "relative whitespace-nowrap",
    label: "relative",
  },
  variants: {
    inside: {
      false: {
        value:
          "col-start-2 row-start-2 self-start [&:not(:has(~[data-slot$=-label])):not([data-slot$=-label]~&)]:row-span-2 [&:not(:has(~[data-slot$=-label])):not([data-slot$=-label]~&)]:row-start-1 [&:not(:has(~[data-slot$=-label])):not([data-slot$=-label]~&)]:self-center",
        label:
          "col-start-2 row-start-1 max-w-full self-end [&:not(:has(~[data-slot$=-value])):not([data-slot$=-value]~&)]:row-span-2 [&:not(:has(~[data-slot$=-value])):not([data-slot$=-value]~&)]:row-start-1 [&:not(:has(~[data-slot$=-value])):not([data-slot$=-value]~&)]:self-center",
      },
      true: {
        value: "col-start-auto text-foreground",
        label: "max-w-[80%] text-center text-xs leading-4 font-normal text-muted-foreground",
      },
    },
    size: { xs: {}, sm: {}, default: {}, lg: {}, xl: {} },
  },
  compoundVariants: [
    {
      inside: true,
      size: ["xs", "sm", "default"],
      class: { value: "text-xs leading-4 font-medium" },
    },
    { inside: true, size: "lg", class: { value: "text-sm leading-5 font-medium" } },
    { inside: true, size: "xl", class: { value: "text-2xl leading-7 font-semibold" } },
  ],
  defaultVariants: { inside: false, size: "default" },
});
