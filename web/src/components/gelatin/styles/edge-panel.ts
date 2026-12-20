import { sheetScrollChain } from "./sheet-scroll-chain";
import { tv } from "./tv";

export const edgePanel = tv({
  base: [
    sheetScrollChain(),
    "relative z-50 flex flex-col bg-background text-start text-foreground shadow-lg outline-none",
    "data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm",
    "data-[side=bottom]:w-full data-[side=bottom]:pb-[env(safe-area-inset-bottom)] data-[side=top]:w-full",
    "[scale:calc(1-0.04*var(--drawer-stack,0))] data-[side=bottom]:origin-top data-[side=left]:origin-left data-[side=right]:origin-right data-[side=top]:origin-bottom",
    "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:bg-black after:opacity-[calc(0.06*var(--drawer-stack,0))] after:content-[''] after:[--drawer-stack:inherit]",
  ],
  variants: {
    kind: {
      sheet: "gap-4 data-[side=bottom]:max-h-[90dvh] data-[side=top]:max-h-[90dvh]",
      drawer: "data-[side=bottom]:max-h-[80dvh] data-[side=top]:max-h-[80dvh]",
    },
    appearance: {
      default:
        "border-border data-[side=bottom]:border-t data-[side=left]:border-r data-[side=right]:border-l data-[side=top]:border-b",
      native: [
        "shadow-xl ring-1 ring-foreground/6",
        "data-[side=bottom]:rounded-t-2xl data-[side=left]:rounded-r-2xl data-[side=right]:rounded-l-2xl data-[side=top]:rounded-b-2xl",
      ],
    },
  },
  compoundVariants: [
    {
      kind: "drawer",
      appearance: "default",
      className:
        "data-[side=bottom]:rounded-t-lg data-[side=left]:rounded-r-lg data-[side=right]:rounded-l-lg data-[side=top]:rounded-b-lg",
    },
    {
      kind: "sheet",
      appearance: "native",
      className:
        "data-[side=bottom]:pt-3 data-[side=bottom]:before:absolute data-[side=bottom]:before:top-2 data-[side=bottom]:before:left-1/2 data-[side=bottom]:before:h-1 data-[side=bottom]:before:w-9 data-[side=bottom]:before:-translate-x-1/2 data-[side=bottom]:before:rounded-full data-[side=bottom]:before:bg-muted-foreground/30 data-[side=bottom]:before:content-['']",
    },
  ],
  defaultVariants: { kind: "sheet", appearance: "default" },
});
