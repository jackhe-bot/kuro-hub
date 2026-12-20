import { DrawerTrigger } from "@ui-sdk/react/drawer";
import type { ComponentProps } from "react";

type SheetTriggerProps = ComponentProps<typeof DrawerTrigger>;

export function SheetTrigger(props: SheetTriggerProps) {
  return <DrawerTrigger {...props} />;
}
