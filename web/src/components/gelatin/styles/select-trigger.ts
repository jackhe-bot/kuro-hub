import { textControl } from "./text-control";
import { tv } from "./tv";

export const selectTrigger = tv({
  extend: textControl,
  base: [
    "flex w-fit cursor-pointer items-center justify-between gap-2 whitespace-nowrap in-data-[slot=field]:w-full",
    "data-open:border-ring data-placeholder:text-muted-foreground",
    "data-readonly:cursor-default",
    "*:data-[slot=select-value]:me-auto *:data-[slot=select-value]:block *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:truncate",
    "*:data-[slot=combobox-value]:me-auto *:data-[slot=combobox-value]:block *:data-[slot=combobox-value]:min-w-0 *:data-[slot=combobox-value]:truncate",
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='text-'])]:text-muted-foreground",
  ],
});
