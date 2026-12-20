import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

import { type KbdVariantProps, kbdVariants } from "./kbd-variants";

type KbdProps = PartProps<"kbd"> & KbdVariantProps;

export function Kbd({
  variant = "default",
  size = "default",
  className,
  render,
  ...props
}: KbdProps) {
  return renderElement(
    "kbd",
    {
      dir: "ltr",
      ...props,
      "data-slot": "kbd",
      "data-variant": variant,
      "data-size": size,
      className: kbdVariants({ variant, size, className: resolveClassName(className, {}) }),
    },
    render,
  );
}
