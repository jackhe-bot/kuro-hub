import { CommandShortcut as CommandShortcutPrimitive } from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

type CommandShortcutProps = ComponentProps<typeof CommandShortcutPrimitive>;

export function CommandShortcut(props: CommandShortcutProps) {
  return <CommandShortcutPrimitive {...props} />;
}
