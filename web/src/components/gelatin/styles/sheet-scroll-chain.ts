import { tv } from "./tv";

export const sheetScrollChain = tv({
  base: [
    "data-[driver=scroll-snap]:overscroll-y-auto!",
    "data-[driver=scroll-snap]:[&_:not([data-drawer-no-drag],[data-drawer-no-drag]_*,.overscroll-none,.overscroll-y-none)]:overscroll-y-auto!",
  ],
});
