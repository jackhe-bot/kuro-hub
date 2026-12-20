import { Tooltip as TooltipPrimitive } from "@ui-sdk/react/tooltip";
import type { ComponentProps } from "react";

type TooltipProps = ComponentProps<typeof TooltipPrimitive>;

export function Tooltip({ delay = 300, ...props }: TooltipProps) {
  return <TooltipPrimitive delay={delay} {...props} />;
}
