import { listItem } from "./list-item";
import { tv } from "./tv";

export const menuItem = tv({
  extend: listItem,
  base: [
    "data-open:bg-accent data-open:text-accent-foreground",
    "*:data-[slot$=shortcut]:ms-auto *:data-[slot$=shortcut]:ps-4 *:data-[slot$=shortcut]:text-xs *:data-[slot$=shortcut]:text-muted-foreground",
  ],
  defaultVariants: { indicator: "none" },
});
