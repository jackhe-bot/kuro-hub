import { DrawerClose } from "@ui-sdk/react/drawer";
import type { ComponentProps } from "react";

type SheetCloseProps = ComponentProps<typeof DrawerClose>;

export function SheetClose(props: SheetCloseProps) {
  return <DrawerClose {...props} />;
}
