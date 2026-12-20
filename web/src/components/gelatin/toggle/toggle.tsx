"use client";

import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { Toggle as TogglePrimitive } from "@ui-sdk/react/toggle";
import type { ComponentProps } from "react";

import { type ToggleVariantProps, toggleVariants } from "./toggle-variants";

type ToggleProps = ComponentProps<typeof TogglePrimitive> & ToggleVariantProps;

export function Toggle({
  variant = "default",
  size: sizeProp,
  appearance: appearanceProp,
  rounded,
  className,
  ...props
}: ToggleProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  return (
    <TogglePrimitive
      data-variant={variant}
      data-size={size}
      data-appearance={appearance}
      className={(state) => {
        return toggleVariants({
          variant,
          size,
          appearance,
          rounded,
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
