import { TooltipTrigger as TooltipTriggerPrimitive } from "@ui-sdk/react/tooltip";
import type { ComponentProps } from "react";

type TooltipTriggerProps = ComponentProps<typeof TooltipTriggerPrimitive>;

export function TooltipTrigger(props: TooltipTriggerProps) {
  return <TooltipTriggerPrimitive {...props} />;
}
