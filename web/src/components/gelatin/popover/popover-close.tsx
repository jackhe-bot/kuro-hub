import { PopoverClose as PopoverClosePrimitive } from "@ui-sdk/react/popover";
import type { ComponentProps } from "react";

type PopoverCloseProps = ComponentProps<typeof PopoverClosePrimitive>;

export function PopoverClose(props: PopoverCloseProps) {
  return <PopoverClosePrimitive {...props} />;
}
