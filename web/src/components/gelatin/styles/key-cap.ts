import { tv } from "./tv";

export const keyCap = tv({
  base: [
    "pointer-events-none inline-flex h-5 w-fit min-w-5 shrink-0 items-center justify-center gap-1 rounded-sm bg-muted px-1 font-sans text-xs font-medium text-muted-foreground select-none",
    "[&_svg:not([class*='size-'])]:size-3",
    "in-data-[slot=tooltip-content]:not-in-data-[appearance=native]:bg-background/20 in-data-[slot=tooltip-content]:not-in-data-[appearance=native]:text-background",
    "in-data-[slot=button]:ms-1 in-data-[variant=default]:bg-primary-foreground/15 in-data-[variant=default]:text-primary-foreground/80 in-data-[variant=destructive]:bg-white/15 in-data-[variant=destructive]:text-white/80",
  ],
});
