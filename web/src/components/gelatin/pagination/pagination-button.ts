import { buttonVariants, ICON_BUTTON_SIZES } from "@/components/gelatin/button/button-variants";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";

type PaginationButtonOptions = {
  size: ControlSize;
  appearance: Appearance;
  current?: boolean;
  square?: boolean;
  className?: string;
};

export function paginationButton({
  size,
  appearance,
  current = false,
  square = false,
  className,
}: PaginationButtonOptions): string {
  return buttonVariants({
    variant: current ? "outline" : "ghost",
    size: square ? ICON_BUTTON_SIZES[size] : size,
    appearance,
    className: [
      square
        ? "aspect-square w-auto px-1.5 tabular-nums"
        : "gap-1 px-2.5 max-sm:aspect-square max-sm:px-0",
      className,
    ],
  });
}
