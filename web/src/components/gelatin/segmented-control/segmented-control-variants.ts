import { segmentedTrack } from "@/components/gelatin/styles/segmented-track";
import { tv } from "@/components/gelatin/styles/tv";

export const segmentedControlVariants = tv({
  extend: segmentedTrack,
  slots: {
    track:
      "hit-area-row data-readonly:pointer-events-none data-[orientation=vertical]:h-auto data-[orientation=vertical]:flex-col data-[orientation=vertical]:items-stretch data-[orientation=vertical]:hit-area-column",
    indicator: [
      "[--indicator-height:var(--segmented-control-indicator-height)] [--indicator-left:var(--segmented-control-indicator-left)] [--indicator-top:var(--segmented-control-indicator-top)] [--indicator-width:var(--segmented-control-indicator-width)]",
      "group-aria-invalid/segmented:ring-[3px] group-aria-invalid/segmented:inset-ring group-aria-invalid/segmented:ring-destructive/20 group-aria-invalid/segmented:inset-ring-destructive group-data-disabled/segmented:opacity-50 dark:group-aria-invalid/segmented:ring-destructive/40",
    ],
    item: [
      "hit-area group-data-[orientation=vertical]/segmented:justify-start group-data-readonly/segmented:hover:text-foreground/60 group-data-readonly/segmented:data-checked:text-foreground",
      "group-data-[rounded=full]/segmented:rounded-full group-data-[rounded=full]/segmented:group-data-[orientation=vertical]/segmented:rounded-[9px]",
      "group-data-full-width/segmented:min-w-0 group-data-full-width/segmented:[&>span]:truncate",
      "group-has-[>[data-slot=segmented-control-indicator]:not([data-visible])]/segmented:data-checked:bg-background",
      "group-has-[>[data-slot=segmented-control-indicator]:not([data-visible])]/segmented:data-checked:shadow-sm",
      "dark:group-has-[>[data-slot=segmented-control-indicator]:not([data-visible])]/segmented:data-checked:border-input",
      "dark:group-has-[>[data-slot=segmented-control-indicator]:not([data-visible])]/segmented:data-checked:bg-input/30",
      "group-aria-invalid/segmented:group-has-[>[data-slot=segmented-control-indicator]:not([data-visible])]/segmented:data-checked:ring-[3px]",
      "group-aria-invalid/segmented:group-has-[>[data-slot=segmented-control-indicator]:not([data-visible])]/segmented:data-checked:inset-ring",
      "group-aria-invalid/segmented:group-has-[>[data-slot=segmented-control-indicator]:not([data-visible])]/segmented:data-checked:ring-destructive/20",
      "group-aria-invalid/segmented:group-has-[>[data-slot=segmented-control-indicator]:not([data-visible])]/segmented:data-checked:inset-ring-destructive",
      "dark:group-aria-invalid/segmented:group-has-[>[data-slot=segmented-control-indicator]:not([data-visible])]/segmented:data-checked:ring-destructive/40",
    ],
  },
  variants: {
    rounded: {
      default: {},
      full: {
        track: "rounded-full data-[orientation=vertical]:rounded-xl",
        indicator: "rounded-full group-data-[orientation=vertical]/segmented:rounded-[9px]",
      },
    },
    fullWidth: {
      true: { track: "flex w-full" },
      false: {},
    },
  },
  defaultVariants: { rounded: "default", fullWidth: false },
});
