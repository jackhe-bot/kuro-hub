import { DialogClose as DialogClosePrimitive } from "@ui-sdk/react/dialog";
import type { ComponentProps } from "react";

type DialogCloseProps = ComponentProps<typeof DialogClosePrimitive>;

export function DialogClose(props: DialogCloseProps) {
  return <DialogClosePrimitive {...props} />;
}
