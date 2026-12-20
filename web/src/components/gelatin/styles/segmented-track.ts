import { focusRing } from "./focus-ring";
import { tv } from "./tv";

export const segmentedTrack = tv({
  slots: {
    track:
      "group/segmented relative inline-flex w-fit items-center justify-center bg-foreground/6 p-[3px] text-muted-foreground",
    indicator: [
      "absolute top-0 [left:0] h-(--indicator-height) w-(--indicator-width) translate-x-(--indicator-left) translate-y-(--indicator-top)",
      "bg-background shadow-sm dark:border dark:border-input dark:bg-input/30",
      "transition-[translate,width,height] not-data-visible:invisible data-[activation-direction=none]:transition-none",
      "duration-(--duration-panel) ease-(--ease-panel)",
    ],
    item: [
      focusRing(),
      "relative z-1 inline-flex h-full flex-1 cursor-pointer items-center justify-center gap-1.5 border border-transparent px-2 py-1 text-sm font-medium whitespace-nowrap text-foreground/60 transition-colors duration-(--duration-hover) ease-(--ease-hover)",
      "hover:text-foreground data-checked:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50 data-selected:text-foreground",
      "rounded-[calc(var(--radius-lg)-3px)] group-data-[appearance=native]/segmented:rounded-[calc(var(--radius-xl)-3px)]",
      "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    ],
  },
  variants: {
    appearance: {
      default: { track: "rounded-lg", indicator: "rounded-[calc(var(--radius-lg)-3px)]" },
      native: { track: "rounded-xl", indicator: "rounded-[calc(var(--radius-xl)-3px)]" },
    },
  },
  defaultVariants: { appearance: "default" },
});
