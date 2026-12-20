import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";
import type { CSSProperties } from "react";

import {
  skeletonText,
  type SkeletonTextVariantProps,
  skeletonTextWidths,
  type SkeletonVariantProps,
  skeletonVariants,
} from "./skeleton-variants";

type SkeletonTextProps = Omit<PartProps<"div">, "children"> &
  SkeletonTextVariantProps &
  SkeletonVariantProps & {
    lines?: number | readonly number[];
  };

export function SkeletonText({
  lines = 3,
  text = "ui",
  pulse = true,
  rounded = "default",
  className,
  render,
  ...props
}: SkeletonTextProps) {
  const widths = typeof lines === "number" ? skeletonTextWidths(lines) : lines;
  const slots = skeletonText({ text });
  const lineClass = skeletonVariants({
    rounded,
    pulse,
    className: slots.line(),
  });
  return renderElement(
    "div",
    {
      "data-slot": "skeleton-text",
      "data-text": text,
      "aria-hidden": true,
      className: slots.root({ className: resolveClassName(className, {}) }),
      ...props,
      children: widths.map((width, place) => {
        const style: CSSProperties & Record<"--skeleton-line-width", string> = {
          "--skeleton-line-width": `${String(Math.round(width * 1000) / 10)}%`,
        };
        return (
          <div
            key={`line-${String(place)}`}
            data-slot="skeleton"
            className={lineClass}
            style={style}
          />
        );
      }),
    },
    render,
  );
}
