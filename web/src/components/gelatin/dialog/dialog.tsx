import { Dialog as DialogPrimitive } from "@ui-sdk/react/dialog";
import type { ComponentProps } from "react";

type DialogProps = ComponentProps<typeof DialogPrimitive>;

export function Dialog({ presentation = "auto", ...props }: DialogProps) {
  return <DialogPrimitive presentation={presentation} {...props} />;
}
