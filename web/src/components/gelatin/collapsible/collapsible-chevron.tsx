import { tv } from "@/components/gelatin/styles/tv";
import { CaretDownIcon, CaretRightIcon } from "@phosphor-icons/react/ssr";
import type { ComponentProps } from "react";

const collapsibleChevron = tv({
  base: "pointer-events-none size-4 shrink-0 text-muted-foreground transition-[rotate] duration-(--duration-panel) ease-(--ease-panel)",
  variants: {
    direction: {
      down: "in-aria-expanded:rotate-180",
      end: "in-aria-expanded:rotate-90 rtl:-scale-x-100 rtl:in-aria-expanded:-rotate-90",
    },
  },
  defaultVariants: { direction: "down" },
});

type CollapsibleChevronProps = ComponentProps<typeof CaretDownIcon> & {
  direction?: "down" | "end";
};

export function CollapsibleChevron({ className, direction, ...props }: CollapsibleChevronProps) {
  const Caret = direction === "end" ? CaretRightIcon : CaretDownIcon;
  return (
    <Caret
      aria-hidden
      data-direction={direction ?? "down"}
      className={collapsibleChevron({ direction, className })}
      {...props}
    />
  );
}
