import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

import { type BadgeVariantProps, badgeVariants } from "./badge-variants";

type BadgeProps = PartProps<"span"> & BadgeVariantProps;

export function Badge({
  variant = "default",
  appearance: appearanceProp,
  size = "default",
  rounded = "full",
  className,
  render,
  ...props
}: BadgeProps) {
  const appearance = useAppearance(appearanceProp);
  return renderElement(
    "span",
    {
      ...props,
      "data-slot": "badge",
      "data-variant": variant,
      "data-appearance": appearance,
      "data-size": size,
      "data-rounded": rounded,
      className: badgeVariants({
        variant,
        appearance,
        size,
        rounded,
        className: resolveClassName(className, {}),
      }),
    },
    render,
  );
}
