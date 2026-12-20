import { MenuSub as DropdownMenuSubPrimitive } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

type DropdownMenuSubProps = ComponentProps<typeof DropdownMenuSubPrimitive>;

export function DropdownMenuSub(props: DropdownMenuSubProps) {
  return <DropdownMenuSubPrimitive {...props} />;
}
