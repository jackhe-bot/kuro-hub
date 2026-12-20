import { tv } from "./tv";

export const scrollJumpButton = tv({
  base: [
    "absolute left-1/2 z-10 inline-flex size-8 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border border-border bg-background text-foreground shadow-md outline-none",
    "opacity-0 transition-[opacity,translate,scale] duration-(--duration-fade) ease-(--ease-fade)",
    "hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-95",
    "not-data-visible:pointer-events-none data-visible:translate-y-0 data-visible:opacity-100",
    "[&_svg]:size-4",
  ],
  variants: {
    edge: {
      end: "bottom-3 translate-y-2",
      start: "top-3 -translate-y-2",
    },
  },
  defaultVariants: { edge: "end" },
});
