import { Drawer } from "@ui-sdk/react/drawer";
import type { ComponentProps } from "react";

type SheetProps = ComponentProps<typeof Drawer>;

export function Sheet({ side = "end", ...props }: SheetProps) {
  return <Drawer side={side} {...props} />;
}
