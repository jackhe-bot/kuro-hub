"use client";

import { itemIcon } from "@/components/gelatin/styles/item-icon";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ToggleIcon as ToggleIconPrimitive } from "@ui-sdk/react/toggle";
import type { ComponentProps } from "react";

type ToggleIconProps = ComponentProps<typeof ToggleIconPrimitive>;

export function ToggleIcon({ className, ...props }: ToggleIconProps) {
  return (
    <ToggleIconPrimitive
      className={(state) => {
        return itemIcon({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
