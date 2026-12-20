"use client";

import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { label } from "@/components/gelatin/styles/label";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { Label as LabelPrimitive } from "@ui-sdk/react/label";
import type { ComponentProps } from "react";

const standaloneLabel = tv({
  extend: label,
  base: [
    "has-disabled:cursor-not-allowed has-disabled:opacity-50 has-data-disabled:cursor-not-allowed has-data-disabled:opacity-50",
    "peer-disabled:cursor-not-allowed peer-disabled:opacity-50 peer-data-disabled:cursor-not-allowed peer-data-disabled:opacity-50",
    "group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50",
  ],
  variants: {
    size: { xs: "text-xs", sm: "", default: "", lg: "", xl: "" },
  },
});

type LabelProps = ComponentProps<typeof LabelPrimitive> & {
  size?: ControlSize;
};

export function Label({ size: sizeProp, className, ...props }: LabelProps) {
  const size = useControlSize(sizeProp);
  return (
    <LabelPrimitive
      data-size={size}
      className={(state) => {
        return standaloneLabel({ size, className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
