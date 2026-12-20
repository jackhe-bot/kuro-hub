import { bindSlidingIndicator } from "./bind-sliding-indicator";
import { segmentedTrack } from "./segmented-track";
import { tv } from "./tv";

export const menuIndicator = tv({
  slots: {
    start: [
      "pointer-events-none absolute start-2 flex size-3.5 items-center justify-center",
      "transition-opacity duration-(--duration-fade) ease-(--ease-fade) data-unchecked:opacity-0 data-unchecked:duration-(--duration-fade-exit)",
    ],
    end: [
      "pointer-events-none ms-auto flex size-4 shrink-0 items-center justify-center ps-0",
      "transition-opacity duration-(--duration-fade) ease-(--ease-fade) data-unchecked:opacity-0 data-unchecked:duration-(--duration-fade-exit)",
    ],
    switch: [
      "pointer-events-none ms-auto inline-flex h-3.5 w-6 shrink-0 items-center rounded-full border border-transparent shadow-xs",
      "bg-input transition-[background-color] duration-(--duration-hover) ease-(--ease-hover) dark:bg-input/80",
      "group-data-checked/menu-choice:bg-primary dark:group-data-checked/menu-choice:bg-primary",
    ],
    thumb: [
      "block size-3 rounded-full bg-background transition-transform duration-(--duration-base) ease-(--ease-out-strong)",
      "group-data-checked/menu-choice:translate-x-[calc(100%-2px)] rtl:group-data-checked/menu-choice:-translate-x-[calc(100%-2px)]",
      "dark:bg-foreground dark:group-data-checked/menu-choice:bg-primary-foreground",
    ],
  },
});

export const menuSegmented = tv({
  extend: segmentedTrack,
  slots: {
    track: "my-1 flex w-auto gap-0.5 rounded-lg p-0.5",
    indicator: "rounded-md data-hidden:opacity-0",
    item: [
      "min-h-7 min-w-0 cursor-default rounded-md px-2 py-0 text-xs font-normal outline-hidden select-none",
      "data-highlighted:bg-foreground/6 data-highlighted:text-foreground pointer-coarse:min-h-11",
    ],
  },
});

export function bindMenuSegmentedPill(group: HTMLElement | null) {
  return group === null
    ? undefined
    : bindSlidingIndicator(group, {
        item: "[data-part=menu-segmented-item]",
        pill: "[data-slot=menu-segmented-pill]",
      });
}
