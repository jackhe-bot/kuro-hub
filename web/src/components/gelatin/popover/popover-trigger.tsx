import { PopoverTrigger as PopoverTriggerPrimitive } from "@ui-sdk/react/popover";
import type { ComponentProps } from "react";

type PopoverTriggerProps = ComponentProps<typeof PopoverTriggerPrimitive>;

export function PopoverTrigger(props: PopoverTriggerProps) {
  return <PopoverTriggerPrimitive {...props} />;
}
