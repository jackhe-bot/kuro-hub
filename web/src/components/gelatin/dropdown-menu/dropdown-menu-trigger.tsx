import { MenuTrigger as DropdownMenuTriggerPrimitive } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

type DropdownMenuTriggerProps = ComponentProps<typeof DropdownMenuTriggerPrimitive>;

export function DropdownMenuTrigger(props: DropdownMenuTriggerProps) {
  return <DropdownMenuTriggerPrimitive {...props} />;
}
