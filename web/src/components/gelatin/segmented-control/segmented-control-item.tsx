"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SegmentedControlItem as SegmentedControlItemPrimitive } from "@ui-sdk/react/segmented-control";
import type { ComponentProps } from "react";

import { segmentedControlVariants } from "./segmented-control-variants";

type SegmentedControlItemProps = ComponentProps<typeof SegmentedControlItemPrimitive>;

export function SegmentedControlItem({ className, ...props }: SegmentedControlItemProps) {
  return (
    <SegmentedControlItemPrimitive
      className={(state) => {
        return segmentedControlVariants().item({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
