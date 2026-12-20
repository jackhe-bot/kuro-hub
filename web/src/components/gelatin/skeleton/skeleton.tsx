import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { type SkeletonVariantProps, skeletonVariants } from "./skeleton-variants";

type SkeletonProps = PartProps<"div"> & SkeletonVariantProps;

export function Skeleton({
  rounded = "default",
  pulse = true,
  className: classNameProp,
  render,
  ...props
}: SkeletonProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "skeleton",
      "data-rounded": rounded,
      "aria-hidden": true,
      className: skeletonVariants({ rounded, pulse, className }),
      ...props,
    },
    render,
  );
}
