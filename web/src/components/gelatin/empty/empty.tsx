import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

const empty = tv({
  base: "group/empty flex w-full min-w-0 flex-1 flex-col items-center justify-center gap-6 p-6 text-center text-balance md:p-12",
  variants: {
    appearance: {
      default: "rounded-lg border-dashed",
      native: "rounded-2xl bg-muted/50",
    },
  },
  defaultVariants: { appearance: "default" },
});

type EmptyProps = PartProps<"div"> & {
  appearance?: Appearance;
};

export function Empty({ appearance: appearanceProp, className, render, ...props }: EmptyProps) {
  const appearance = useAppearance(appearanceProp);
  return renderElement(
    "div",
    {
      ...props,
      "data-slot": "empty",
      "data-appearance": appearance,
      className: empty({ appearance, className: resolveClassName(className, {}) }),
    },
    render,
  );
}
