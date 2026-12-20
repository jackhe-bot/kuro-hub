import { Popover as PopoverPrimitive } from "@ui-sdk/react/popover";
import type { ComponentProps } from "react";

type PopoverProps = ComponentProps<typeof PopoverPrimitive>;

export function Popover(props: PopoverProps) {
  return <PopoverPrimitive {...props} />;
}
