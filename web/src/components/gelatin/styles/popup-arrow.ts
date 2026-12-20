import { tv } from "./tv";

export const popupArrow = tv({
  base: "pointer-events-none absolute size-2.5 rotate-45",
  variants: {
    tone: {
      popover:
        "border-border bg-popover data-[side=bottom]:-top-1.5 data-[side=bottom]:border-t data-[side=bottom]:border-l data-[side=left]:-right-1.5 data-[side=left]:border-t data-[side=left]:border-r data-[side=right]:-left-1.5 data-[side=right]:border-b data-[side=right]:border-l data-[side=top]:-bottom-1.5 data-[side=top]:border-r data-[side=top]:border-b",
      tooltip:
        "rounded-[2px] bg-foreground data-[side=bottom]:-top-0.75 data-[side=left]:-right-0.75 data-[side=right]:-left-0.75 data-[side=top]:-bottom-0.75",
    },
    appearance: { default: "", native: "border-transparent" },
  },
  compoundVariants: [{ tone: "tooltip", appearance: "native", className: "bg-popover" }],
  defaultVariants: { tone: "popover", appearance: "default" },
});
