import { focusRing } from "@/components/gelatin/styles/focus-ring";
import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

export const switchVariants = tv({
  slots: {
    root: [
      "group/switch inline-flex shrink-0 cursor-pointer items-center rounded-full border border-transparent shadow-xs",
      "transition-[background-color,box-shadow] duration-(--duration-hover) ease-(--ease-hover)",
      "data-checked:bg-primary data-unchecked:bg-input dark:data-unchecked:bg-input/80",
      "hover:data-checked:bg-primary/90 hover:data-unchecked:bg-foreground/15 dark:hover:data-unchecked:bg-foreground/20",
      "data-readonly:pointer-events-none data-readonly:bg-muted data-readonly:shadow-none data-readonly:inset-ring data-readonly:inset-ring-foreground/12 dark:data-readonly:bg-muted",
      "data-disabled:cursor-not-allowed data-disabled:opacity-50",
      "data-invalid:ring-[3px] data-invalid:ring-destructive/20 dark:data-invalid:ring-destructive/40",
      focusRing(),
      "hit-area",
    ],
    thumb: [
      "pointer-events-none block rounded-full bg-background ring-0 transition-transform duration-(--duration-base) ease-(--ease-out-strong)",
      "origin-left data-checked:origin-right rtl:origin-right rtl:data-checked:origin-left",
      "group-active/switch:not-group-data-disabled/switch:not-group-data-readonly/switch:scale-x-115",
      "data-checked:translate-x-[calc(100%-2px)] data-unchecked:translate-x-0 rtl:data-checked:-translate-x-[calc(100%-2px)]",
      "dark:data-checked:bg-primary-foreground dark:data-unchecked:bg-foreground",
      "group-data-readonly/switch:bg-foreground/30 group-data-readonly/switch:shadow-none group-data-readonly/switch:data-checked:bg-foreground dark:group-data-readonly/switch:bg-foreground/30 dark:group-data-readonly/switch:data-checked:bg-foreground",
    ],
  },
  variants: {
    size: {
      default: { root: "h-[1.15rem] w-8", thumb: "size-4" },
      sm: { root: "h-3.5 w-6", thumb: "size-3" },
      lg: { root: "h-6 w-10", thumb: "size-5" },
    },
    appearance: {
      default: {},
      native: {
        root: "shadow-none",
        thumb: "bg-card shadow-sm dark:data-checked:bg-card dark:data-unchecked:bg-card",
      },
    },
    rounded: {
      full: {},
      default: {},
    },
  },
  compoundVariants: [
    {
      rounded: "default",
      size: "sm",
      class: {
        root: "rounded-[4px] radius-picked:rounded-[calc(var(--radius)/3)]",
        thumb: "rounded-[3px] radius-picked:rounded-[max(0px,calc(var(--radius)/3-1px))]",
      },
    },
    {
      rounded: "default",
      size: "default",
      class: {
        root: "rounded-[5px] radius-picked:rounded-[calc(var(--radius)*5/12)]",
        thumb: "rounded-[4px] radius-picked:rounded-[calc(var(--radius)/3)]",
      },
    },
    { rounded: "default", size: "lg", class: { root: "rounded-[6px]", thumb: "rounded-[5px]" } },
  ],
  defaultVariants: { size: "default", appearance: "default", rounded: "full" },
});

export type SwitchVariantProps = VariantProps<typeof switchVariants>;
