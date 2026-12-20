import { DialogTrigger as DialogTriggerPrimitive } from "@ui-sdk/react/dialog";
import type { ComponentProps } from "react";

type DialogTriggerProps = ComponentProps<typeof DialogTriggerPrimitive>;

export function DialogTrigger(props: DialogTriggerProps) {
  return <DialogTriggerPrimitive {...props} />;
}
