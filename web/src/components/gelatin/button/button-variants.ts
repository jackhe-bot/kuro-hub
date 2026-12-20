import { type ControlSize, controlSize } from "@/components/gelatin/styles/control-size";
import { focusRing } from "@/components/gelatin/styles/focus-ring";
import { glass } from "@/components/gelatin/styles/glass";
import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

const endPadding = tv({
  variants: {
    size: {
      xs: [
        "has-[>svg:not([data-icon]),>[data-slot=button-label]>svg:not([data-icon])]:px-1.5",
        "has-[>[data-icon=inline-start],>[data-slot=button-label]>[data-icon=inline-start]]:ps-1.5 [&[data-spinner=start]:is([data-loading],[data-pending])]:ps-1.5",
        "has-[>[data-icon=inline-end],>[data-slot=button-label]>[data-icon=inline-end]]:pe-1.5",
        "[--button-kbd-inset:2px] has-[>[data-slot=kbd]:last-child]:pe-0.5",
      ],
      sm: [
        "has-[>svg:not([data-icon]),>[data-slot=button-label]>svg:not([data-icon])]:px-2.5",
        "has-[>[data-icon=inline-start],>[data-slot=button-label]>[data-icon=inline-start]]:ps-2.5 [&[data-spinner=start]:is([data-loading],[data-pending])]:ps-2.5",
        "has-[>[data-icon=inline-end],>[data-slot=button-label]>[data-icon=inline-end]]:pe-2.5",
        "[--button-kbd-inset:6px] has-[>[data-slot=kbd]:last-child]:pe-1.5",
      ],
      default: [
        "has-[>svg:not([data-icon]),>[data-slot=button-label]>svg:not([data-icon])]:px-3",
        "has-[>[data-icon=inline-start],>[data-slot=button-label]>[data-icon=inline-start]]:ps-3 [&[data-spinner=start]:is([data-loading],[data-pending])]:ps-3",
        "has-[>[data-icon=inline-end],>[data-slot=button-label]>[data-icon=inline-end]]:pe-3",
        "[--button-kbd-inset:8px] has-[>[data-slot=kbd]:last-child]:pe-2",
      ],
      lg: [
        "has-[>svg:not([data-icon]),>[data-slot=button-label]>svg:not([data-icon])]:px-4",
        "has-[>[data-icon=inline-start],>[data-slot=button-label]>[data-icon=inline-start]]:ps-4 [&[data-spinner=start]:is([data-loading],[data-pending])]:ps-4",
        "has-[>[data-icon=inline-end],>[data-slot=button-label]>[data-icon=inline-end]]:pe-4",
        "[--button-kbd-inset:10px] has-[>[data-slot=kbd]:last-child]:pe-2.5",
      ],
      xl: [
        "has-[>svg:not([data-icon]),>[data-slot=button-label]>svg:not([data-icon])]:px-6",
        "has-[>[data-icon=inline-start],>[data-slot=button-label]>[data-icon=inline-start]]:ps-6 [&[data-spinner=start]:is([data-loading],[data-pending])]:ps-6",
        "has-[>[data-icon=inline-end],>[data-slot=button-label]>[data-icon=inline-end]]:pe-6",
        "[--button-kbd-inset:12px] has-[>[data-slot=kbd]:last-child]:pe-3",
      ],
    },
  },
});

export const buttonVariants = tv({
  base: [
    "hit-area relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 font-medium whitespace-nowrap select-none",
    "transition-[background-color,color,border-color,box-shadow,scale,opacity] duration-(--duration-press) ease-(--ease-press)",
    focusRing(),
    "active:scale-[0.97]",
    "data-disabled:pointer-events-none data-disabled:not-data-loading:opacity-50",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0",
    "[&[data-spinner=start]:is([data-loading],[data-pending])>:is(svg:first-of-type,[data-icon=inline-start])]:hidden",
    "data-pending:[&_[data-show=idle]]:hidden not-data-pending:[&_[data-show=pending]]:hidden",
  ],
  variants: {
    variant: {
      default:
        "bg-primary bg-linear-to-b from-primary-top to-primary text-primary-foreground shadow-sheen [--sheen-edge:var(--color-primary-edge)] hover:opacity-90 data-popup-open:opacity-90",
      destructive:
        "bg-destructive bg-linear-to-b from-destructive-top to-destructive text-destructive-foreground shadow-sheen [--sheen-edge:var(--color-destructive-edge)] hover:opacity-90 focus-visible:ring-destructive/20 data-popup-open:opacity-90 dark:focus-visible:ring-destructive/40",
      outline:
        "border border-input bg-field shadow-xs hover:bg-accent hover:text-accent-foreground data-popup-open:bg-accent data-popup-open:text-accent-foreground dark:hover:bg-input/50 dark:data-popup-open:bg-input/50",
      secondary:
        "bg-secondary text-secondary-foreground hover:bg-secondary/80 data-popup-open:bg-secondary/80",
      ghost:
        "hover:bg-accent hover:text-accent-foreground data-popup-open:bg-accent data-popup-open:text-accent-foreground dark:hover:bg-accent/50 dark:data-popup-open:bg-accent/50",
      dashed: [
        "border border-dashed border-muted-foreground/50 bg-transparent text-muted-foreground",
        "hover:border-foreground/55 hover:bg-accent hover:text-foreground data-popup-open:bg-accent data-popup-open:text-foreground",
        "focus-visible:text-foreground active:border-foreground/60",
      ],
      "destructive-outline": [
        "border border-destructive-border bg-field text-destructive-soft-foreground shadow-xs",
        "hover:border-destructive/45 hover:bg-destructive-soft data-popup-open:bg-destructive-soft",
        "focus-visible:border-destructive focus-visible:ring-destructive/20 active:bg-destructive/20 dark:focus-visible:ring-destructive/40",
      ],
      media: "focus-visible:ring-[oklch(0.99_0.004_75/40%)]",
    },
    size: {
      xs: [controlSize({ size: "xs" }), "gap-1 px-2", endPadding({ size: "xs" })],
      sm: [controlSize({ size: "sm" }), "gap-1.5 px-3", endPadding({ size: "sm" })],
      default: [controlSize({ size: "default" }), "px-4 py-2", endPadding({ size: "default" })],
      lg: [controlSize({ size: "lg" }), "px-6", endPadding({ size: "lg" })],
      xl: [controlSize({ size: "xl" }), "px-8", endPadding({ size: "xl" })],
      "icon-xs": [controlSize({ size: "xs" }), "w-6"],
      "icon-sm": [controlSize({ size: "sm" }), "w-8"],
      icon: [controlSize({ size: "default" }), "w-9"],
      "icon-lg": [controlSize({ size: "lg" }), "w-10"],
      "icon-xl": [controlSize({ size: "xl" }), "w-11"],
      inline:
        "h-auto gap-1 p-0 align-baseline text-[length:inherit] leading-[inherit] [--hit-area-min-width:0px]",
    },
    appearance: {
      default:
        "rounded-md *:data-[slot=kbd]:rounded-[max(0px,calc(var(--radius-md)-var(--button-kbd-inset,0px)))]",
      native:
        "rounded-full bg-none shadow-none *:data-[slot=kbd]:rounded-full radius-picked:rounded-md radius-picked:*:data-[slot=kbd]:rounded-[max(0px,calc(var(--radius-md)-var(--button-kbd-inset,0px)))]",
    },
    rounded: {
      default: "",
      full: "",
    },
    glass: {
      dark: "",
      light: "",
      clear: "",
    },
  },
  compoundVariants: [
    {
      appearance: "native",
      variant: ["outline", "dashed"],
      className:
        "border-transparent bg-muted hover:bg-accent dark:border-transparent dark:bg-muted dark:hover:bg-accent",
    },
    {
      appearance: "native",
      variant: "destructive-outline",
      className:
        "border-transparent bg-destructive-soft shadow-none hover:bg-destructive/20 dark:border-transparent",
    },
    {
      rounded: "full",
      className:
        "rounded-full *:data-[slot=kbd]:rounded-full radius-picked:rounded-md radius-picked:*:data-[slot=kbd]:rounded-[max(0px,calc(var(--radius-md)-var(--button-kbd-inset,0px)))]",
    },
    { variant: "media", glass: "dark", className: glass({ tone: "dark", interactive: true }) },
    { variant: "media", glass: "light", className: glass({ tone: "light", interactive: true }) },
    { variant: "media", glass: "clear", className: glass({ tone: "clear", interactive: true }) },
  ],
  defaultVariants: {
    variant: "default",
    size: "default",
    appearance: "default",
    rounded: "default",
    glass: "dark",
  },
});

export const buttonBusyVariants = tv({
  slots: {
    label: "inline-flex min-w-0 items-center gap-[inherit] opacity-0",
    spinner: "",
  },
  variants: {
    placement: {
      center: { spinner: "absolute inset-0 m-auto" },
      start: { spinner: "" },
    },
  },
  defaultVariants: { placement: "center" },
});

export type ButtonVariantProps = VariantProps<typeof buttonVariants>;

export const ICON_BUTTON_SIZES = {
  xs: "icon-xs",
  sm: "icon-sm",
  default: "icon",
  lg: "icon-lg",
  xl: "icon-xl",
} as const satisfies Record<ControlSize, string>;
