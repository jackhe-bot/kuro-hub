"use client";

import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { controlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

const buttonGroupText = tv({
  base: "flex items-center gap-2 px-4 text-sm font-medium [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
  variants: {
    appearance: {
      default: "rounded-md border border-border bg-muted shadow-xs",
      native: "rounded-full bg-secondary text-secondary-foreground radius-picked:rounded-md",
    },
  },
  defaultVariants: { appearance: "default" },
});

type ButtonGroupTextProps = PartProps<"div"> & {
  appearance?: Appearance;
};

export function ButtonGroupText({
  appearance: appearanceProp,
  className,
  render,
  ...props
}: ButtonGroupTextProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(undefined);
  return renderElement(
    "div",
    {
      ...props,
      "data-slot": "button-group-text",
      className: buttonGroupText({
        appearance,
        className: [controlSize({ size }), resolveClassName(className, {})],
      }),
    },
    render,
  );
}
