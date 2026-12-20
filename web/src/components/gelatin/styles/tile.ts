import { tv } from "./tv";

export const tile = tv({
  slots: {
    root: [
      "group/tile hit-area relative inline-flex shrink-0 cursor-pointer flex-col items-center gap-1.5 outline-none select-none focus-visible:z-10",
      "data-disabled:pointer-events-none data-disabled:opacity-50 data-readonly:pointer-events-none",
    ],
    box: [
      "relative flex items-center justify-center gap-2 self-stretch rounded-lg border border-input bg-field px-2 text-sm text-muted-foreground shadow-xs",
      "transition-[background-color,color,border-color,box-shadow] duration-(--duration-hover) ease-(--ease-hover)",
      "before:pointer-events-none before:absolute before:-inset-px before:rounded-lg before:opacity-0 before:inset-ring-2 before:inset-ring-primary before:transition-opacity before:duration-(--duration-fade) before:ease-(--ease-fade)",
      "group-hover/tile:bg-accent dark:group-hover/tile:bg-input/50",
      "group-data-checked/tile:text-foreground group-data-pressed/tile:text-foreground group-data-checked/tile:before:opacity-100 group-data-pressed/tile:before:opacity-100",
      "*:data-glyph:opacity-75 *:data-glyph:transition-opacity *:data-glyph:duration-(--duration-fade) *:data-glyph:ease-(--ease-fade)",
      "group-hover/tile:*:data-glyph:opacity-95 group-data-checked/tile:*:data-glyph:opacity-100 group-data-pressed/tile:*:data-glyph:opacity-100",
      "group-focus-visible/tile:border-ring group-focus-visible/tile:ring-[3px] group-focus-visible/tile:ring-ring/50",
      "group-data-invalid/tile:border-destructive group-data-invalid/tile:ring-[3px] group-data-invalid/tile:ring-destructive/20 dark:group-data-invalid/tile:ring-destructive/40",
      "group-data-readonly/tile:border-muted-foreground group-data-readonly/tile:shadow-none",
      "[&_svg]:pointer-events-none [&_svg]:shrink-0",
    ],
    caption:
      "text-xs leading-4 text-muted-foreground transition-colors duration-(--duration-hover) ease-(--ease-hover) group-data-checked/tile:text-foreground group-data-pressed/tile:text-foreground",
  },
  variants: {
    size: {
      sm: { box: "h-10 min-w-14 [&_svg:not([class*='size-'])]:size-6" },
      default: { box: "h-12 min-w-18 [&_svg:not([class*='size-'])]:size-7" },
      lg: { box: "h-14 min-w-22 [&_svg:not([class*='size-'])]:size-8" },
    },
    media: {
      true: {
        box: "aspect-square h-auto min-w-20 p-0 *:size-full *:rounded-[calc(var(--radius-lg)-1px)] *:object-cover before:z-1",
      },
      false: {},
    },
  },
  defaultVariants: { size: "default", media: false },
});

export type TileSize = "sm" | "default" | "lg";
