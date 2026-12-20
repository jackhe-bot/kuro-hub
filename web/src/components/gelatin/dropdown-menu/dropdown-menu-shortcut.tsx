import { MenuShortcut as DropdownMenuShortcutPrimitive } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

type DropdownMenuShortcutProps = ComponentProps<typeof DropdownMenuShortcutPrimitive>;

export function DropdownMenuShortcut(props: DropdownMenuShortcutProps) {
  return <DropdownMenuShortcutPrimitive {...props} />;
}
