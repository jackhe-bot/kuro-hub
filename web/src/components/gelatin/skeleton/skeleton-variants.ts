import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

export const skeletonVariants = tv({
  base: "bg-foreground/8",
  variants: {
    rounded: { default: "rounded-md", full: "rounded-full" },
    pulse: { true: "animate-pulse", false: "" },
  },
  defaultVariants: { rounded: "default", pulse: true },
});

export const skeletonText = tv({
  slots: { root: "flex flex-col", line: "w-(--skeleton-line-width)" },
  variants: {
    text: {
      meta: { line: "my-1 h-2" },
      ui: { line: "my-1 h-3" },
      prose: { line: "my-1.5 h-2.5" },
      title: { line: "my-1 h-4" },
    },
  },
  defaultVariants: { text: "ui" },
});

export type SkeletonVariantProps = VariantProps<typeof skeletonVariants>;
export type SkeletonTextVariantProps = VariantProps<typeof skeletonText>;

const TEXT_LINE_WIDTHS = [0.94, 0.88, 0.97, 0.91] as const;
const LAST_LINE_WIDTH = 0.62;

export function skeletonTextWidths(count: number): readonly number[] {
  return Array.from({ length: count }, (_, index) => {
    return index === count - 1 && count > 1
      ? LAST_LINE_WIDTH
      : (TEXT_LINE_WIDTHS[index % TEXT_LINE_WIDTHS.length] ?? 1);
  });
}
