import { CommandPage as CommandPagePrimitive } from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

type CommandPageProps = ComponentProps<typeof CommandPagePrimitive>;

export function CommandPage(props: CommandPageProps) {
  return <CommandPagePrimitive {...props} />;
}
