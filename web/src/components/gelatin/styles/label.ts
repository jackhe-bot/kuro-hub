import { tv } from "./tv";

export const label = tv({
  base: [
    "flex items-center gap-2 text-sm leading-none font-medium select-none",
    "data-disabled:pointer-events-none data-disabled:opacity-50",
    "group-data-disabled/field:pointer-events-none group-data-disabled/field:opacity-50",
  ],
});
