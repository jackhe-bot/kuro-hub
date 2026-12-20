import { type DataColor, dataColor } from "@/components/gelatin/styles/data-color";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { type DotVariantProps, dotVariants } from "./dot-variants";

type DotProps = PartProps<"span"> &
  DotVariantProps & {
    color?: DataColor;
  };

export function Dot({
  variant = "default",
  tone = "neutral",
  size = "default",
  pulse = false,
  color,
  className,
  render,
  ...props
}: DotProps) {
  const named = props["aria-label"] !== undefined;
  return renderElement(
    "span",
    {
      role: named ? "img" : undefined,
      "aria-hidden": named ? undefined : true,
      ...props,
      "data-slot": "dot",
      "data-variant": variant,
      "data-tone": tone,
      "data-color": color,
      "data-size": size,
      className: dotVariants({
        variant,
        tone,
        size,
        pulse,
        className: [
          color === undefined ? undefined : dataColor({ color }),
          resolveClassName(className, {}),
        ],
      }),
    },
    render,
  );
}

export function dotColor(
  word:
    | NonNullable<DotVariantProps["variant"]>
    | Exclude<NonNullable<DotVariantProps["tone"]>, "neutral">
    | DataColor,
): Pick<DotProps, "variant" | "tone" | "color"> {
  if (word === "default" || word === "muted" || word === "ring") {
    return { variant: word };
  }
  if (word === "success" || word === "warning" || word === "info" || word === "destructive") {
    return { tone: word };
  }
  return { color: word };
}
