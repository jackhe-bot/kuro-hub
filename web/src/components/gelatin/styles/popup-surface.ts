import { popupMotion } from "./popup-motion";
import { sheetGrabber } from "./sheet-grabber";
import { sheetScrollChain } from "./sheet-scroll-chain";
import { tv } from "./tv";

export const popupSurface = tv({
  extend: popupMotion,
  base: [
    sheetGrabber(),
    sheetScrollChain(),
    "data-[presentation=sheet]:pt-5",
    "z-50 bg-popover text-popover-foreground outline-none",
    "data-[presentation=sheet]:max-h-[85dvh] data-[presentation=sheet]:w-full data-[presentation=sheet]:rounded-t-2xl data-[presentation=sheet]:rounded-b-none data-[presentation=sheet]:px-2 data-[presentation=sheet]:pb-[max(0.5rem,env(safe-area-inset-bottom))]",
    "data-[presentation=sheet]:duration-(--duration-sheet) data-[presentation=sheet]:ease-(--ease-sheet) data-[presentation=sheet]:data-ending-style:scale-100 data-[presentation=sheet]:data-ending-style:[transform:translateY(100%)] data-[presentation=sheet]:data-starting-style:scale-100 data-[presentation=sheet]:data-starting-style:[transform:translateY(100%)]",
  ],
  variants: {
    content: {
      list: "max-h-(--available-height) max-w-(--available-width) min-w-[8rem] overflow-x-hidden overflow-y-auto overscroll-contain p-(--popup-inset) [--popup-inset:calc(var(--spacing)*1)] data-[presentation=sheet]:[--popup-inset:0px] pointer-fine:overscroll-none",
      viewport:
        "h-(--viewport-height) w-(--viewport-width) overflow-hidden transition-[opacity,scale,width,height,left,top] duration-(--duration-base) [--panel-height:var(--available-height)]",
      windowed:
        "flex max-h-(--available-height) max-w-(--available-width) min-w-[8rem] flex-col overflow-visible",
      panel:
        "w-72 max-w-(--available-width) p-4 data-[presentation=sheet]:max-w-none data-[presentation=sheet]:p-4 data-[presentation=sheet]:pt-7 data-[presentation=sheet]:pb-[max(1rem,env(safe-area-inset-bottom))]",
    },
    filtered: {
      autocomplete:
        "not-has-[[data-slot=autocomplete-item]:not([hidden])]:not-has-[[data-slot=autocomplete-empty][data-empty]]:not-has-[[data-slot=autocomplete-empty][data-loading]]:invisible",
      combobox:
        "not-has-[[data-slot=combobox-item]:not([hidden])]:not-has-[[data-slot=combobox-empty][data-empty]]:not-has-[[data-slot=combobox-empty][data-loading]]:invisible",
    },
    appearance: {
      default: "rounded-lg border border-border shadow-md",
      native: "rounded-xl border border-transparent shadow-lg ring-1 ring-foreground/6",
    },
  },
  defaultVariants: { content: "list", appearance: "default" },
});
