import { sheetGrabber } from "./sheet-grabber";
import { sheetScrollChain } from "./sheet-scroll-chain";
import { tv } from "./tv";

export const modalPanel = tv({
  base: [
    sheetGrabber(),
    sheetScrollChain(),
    "data-[presentation=sheet]:pt-8",
    "z-50 grid gap-4 bg-background p-6 text-start text-foreground shadow-lg outline-none",
    "not-data-[presentation=sheet]:fixed not-data-[presentation=sheet]:inset-0 not-data-[presentation=sheet]:m-auto not-data-[presentation=sheet]:h-fit not-data-[presentation=sheet]:max-h-[calc(100dvh-2rem)] not-data-[presentation=sheet]:w-full not-data-[presentation=sheet]:max-w-[calc(100%-2rem)] not-data-[presentation=sheet]:overflow-y-auto",
    "not-data-[presentation=sheet]:transition-[opacity,scale] not-data-[presentation=sheet]:duration-(--duration-overlay) not-data-[presentation=sheet]:ease-(--ease-overlay)",
    "not-data-[presentation=sheet]:data-ending-style:scale-96 not-data-[presentation=sheet]:data-ending-style:opacity-0 not-data-[presentation=sheet]:data-ending-style:duration-(--duration-overlay-exit) not-data-[presentation=sheet]:data-ending-style:ease-(--ease-overlay-exit) not-data-[presentation=sheet]:data-starting-style:scale-96 not-data-[presentation=sheet]:data-starting-style:opacity-0",
    "data-[presentation=sheet]:max-h-[90dvh] data-[presentation=sheet]:w-full data-[presentation=sheet]:overflow-y-auto data-[presentation=sheet]:rounded-t-2xl data-[presentation=sheet]:rounded-b-none data-[presentation=sheet]:pb-[max(1.5rem,env(safe-area-inset-bottom))]",
  ],
  variants: {
    size: {
      default: "not-data-[presentation=sheet]:sm:max-w-lg",
      sm: "not-data-[presentation=sheet]:max-w-xs",
    },
    appearance: {
      default: "rounded-lg border border-border",
      native: "rounded-2xl border border-transparent shadow-xl ring-1 ring-foreground/6",
    },
  },
  defaultVariants: { size: "default", appearance: "default" },
});
