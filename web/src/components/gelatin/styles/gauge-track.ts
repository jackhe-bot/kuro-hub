import { gaugeBar } from "./gauge-bar";
import { tv } from "./tv";

export const gaugeTrack = tv({
  extend: gaugeBar,
  slots: {
    label: "whitespace-normal",
    value: "data-complete:text-foreground",
    indicator: [
      "not-data-indeterminate:w-full! not-data-indeterminate:[translate:calc((var(--gauge-fill,100%)-100%)*var(--gauge-dir,1))_0] rtl:[--gauge-dir:-1]",
      "transition-[translate] duration-(--duration-panel) ease-(--ease-panel)",
      "data-indeterminate:w-2/5 data-indeterminate:animate-progress-indeterminate data-indeterminate:[animation-timing-function:linear] rtl:data-indeterminate:[animation-direction:reverse]",
    ],
    segments: "relative col-span-full flex w-full items-center",
    segment: "group/segment relative shrink-0 bg-foreground/10",
    segmentFill:
      "absolute inset-0 opacity-0 transition-opacity duration-(--duration-fade) ease-(--ease-fade) data-filled:opacity-100",
  },
  variants: {
    glow: {
      true: {
        track: "overflow-visible",
        indicator:
          "text-(--gauge-ink) glow not-data-indeterminate:w-(--gauge-fill)! not-data-indeterminate:[translate:none]",
        segmentFill: "text-(--gauge-ink) glow",
      },
      false: {},
    },
    variant: {
      bar: {},
      ticks: { segments: "justify-between", segment: "min-w-px shrink" },
      segments: { segments: "gap-0.5", segment: "flex-1" },
      steps: { segments: "gap-0.5", segment: "flex-1" },
      dots: {
        segments: "justify-between",
        segment: "aspect-square min-w-px shrink rounded-full",
        segmentFill: "rounded-full",
      },
    },
    segmentSize: { xs: {}, sm: {}, default: {}, lg: {} },
    rounded: { default: {}, full: {} },
    fill: {
      default: { segmentFill: "bg-primary [--gauge-ink:var(--color-primary)]" },
      foreground: { segmentFill: "bg-foreground [--gauge-ink:var(--color-foreground)]" },
      success: {
        indicator: "[--gauge-ink:var(--color-success)]",
        segmentFill: "bg-success [--gauge-ink:var(--color-success)]",
      },
      warning: {
        indicator: "[--gauge-ink:var(--color-warning)]",
        segmentFill: "bg-warning [--gauge-ink:var(--color-warning)]",
      },
      destructive: {
        indicator: "[--gauge-ink:var(--color-destructive)]",
        segmentFill: "bg-destructive [--gauge-ink:var(--color-destructive)]",
      },
      info: {
        indicator: "[--gauge-ink:var(--color-info)]",
        segmentFill: "bg-info [--gauge-ink:var(--color-info)]",
      },
      muted: {
        indicator: "[--gauge-ink:var(--color-muted-foreground)]",
        segmentFill: "bg-muted-foreground/50 [--gauge-ink:var(--color-muted-foreground)]",
      },
    },
  },
  compoundVariants: [
    { fill: "default", className: { indicator: "[--gauge-ink:var(--color-primary)]" } },
    { variant: "ticks", segmentSize: "xs", className: { segment: "h-3 w-0.5" } },
    { variant: "ticks", segmentSize: "sm", className: { segment: "h-4 w-0.75" } },
    { variant: "ticks", segmentSize: "default", className: { segment: "h-6 w-1" } },
    { variant: "ticks", segmentSize: "lg", className: { segment: "h-8 w-1.5" } },
    { variant: ["segments", "steps"], segmentSize: "xs", className: { segment: "h-1" } },
    { variant: ["segments", "steps"], segmentSize: "sm", className: { segment: "h-1.5" } },
    { variant: ["segments", "steps"], segmentSize: "default", className: { segment: "h-2" } },
    { variant: ["segments", "steps"], segmentSize: "lg", className: { segment: "h-3" } },
    { variant: "dots", segmentSize: "xs", className: { segment: "w-1" } },
    { variant: "dots", segmentSize: "sm", className: { segment: "w-1.5" } },
    { variant: "dots", segmentSize: "default", className: { segment: "w-2" } },
    { variant: "dots", segmentSize: "lg", className: { segment: "w-3" } },
    {
      variant: ["ticks", "segments"],
      rounded: "default",
      className: { segment: "rounded-xs", segmentFill: "rounded-xs" },
    },
    {
      variant: ["ticks", "segments"],
      rounded: "full",
      className: { segment: "rounded-full", segmentFill: "rounded-full" },
    },
    {
      variant: "steps",
      rounded: "default",
      className: {
        segment: "first:rounded-s-xs last:rounded-e-xs",
        segmentFill: "group-first/segment:rounded-s-xs group-last/segment:rounded-e-xs",
      },
    },
    {
      variant: "steps",
      rounded: "full",
      className: {
        segment: "first:rounded-s-full last:rounded-e-full",
        segmentFill: "group-first/segment:rounded-s-full group-last/segment:rounded-e-full",
      },
    },
  ],
  defaultVariants: {
    glow: false,
    variant: "bar",
    segmentSize: "default",
    rounded: "default",
    fill: "default",
  },
});

export const GAUGE_SEGMENT_COUNTS = { ticks: 30, segments: 10, steps: 5, dots: 20 } as const;

export type GaugeVariant = "bar" | keyof typeof GAUGE_SEGMENT_COUNTS;

export const gaugeThickness = tv({
  variants: { thickness: { auto: "", thin: "h-1", thick: "h-2" } },
  defaultVariants: { thickness: "auto" },
});
