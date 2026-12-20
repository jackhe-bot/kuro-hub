"use client";

import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { controlSize } from "@/components/gelatin/styles/control-size";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import {
  SegmentedControlIndicator,
  SegmentedControl as SegmentedControlPrimitive,
} from "@ui-sdk/react/segmented-control";
import type { ComponentProps } from "react";

import { segmentedControlVariants } from "./segmented-control-variants";

type SegmentedControlProps = ComponentProps<typeof SegmentedControlPrimitive> & {
  appearance?: Appearance;
  size?: ControlSize;
  rounded?: "default" | "full";
  fullWidth?: boolean;
};

export function SegmentedControl({
  appearance: appearanceProp,
  size: sizeProp,
  rounded = "default",
  fullWidth = false,
  className,
  children,
  ...props
}: SegmentedControlProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  const slots = segmentedControlVariants({ appearance, rounded, fullWidth });
  return (
    <SegmentedControlPrimitive
      data-appearance={appearance}
      data-size={size}
      data-rounded={rounded}
      data-full-width={fullWidth ? "" : undefined}
      className={(state) => {
        return slots.track({
          className: [controlSize({ size }), resolveClassName(className, state)],
        });
      }}
      {...props}
    >
      {(state) => {
        return (
          <>
            <SegmentedControlIndicator className={slots.indicator()} />
            {typeof children === "function" ? children(state) : children}
          </>
        );
      }}
    </SegmentedControlPrimitive>
  );
}
