import { tv } from "./tv";

export type ControlSize = "xs" | "sm" | "default" | "lg" | "xl";

export type ChoiceSize = "sm" | "default" | "lg";

export function toChoiceSize(size: ControlSize): ChoiceSize {
  return size === "xs" ? "sm" : size === "xl" ? "lg" : size;
}

export const controlSize = tv({
  variants: {
    size: {
      xs: "h-6 text-xs [&_svg:not([class*='size-'])]:size-3",
      sm: "h-8 text-sm [&_svg:not([class*='size-'])]:size-4",
      default: "h-9 text-sm [&_svg:not([class*='size-'])]:size-4",
      lg: "h-10 text-sm [&_svg:not([class*='size-'])]:size-4",
      xl: "h-11 text-base [&_svg:not([class*='size-'])]:size-5",
    },
  },
  defaultVariants: { size: "default" },
});
