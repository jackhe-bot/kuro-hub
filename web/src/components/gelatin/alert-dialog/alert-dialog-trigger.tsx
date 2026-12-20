import { AlertDialogTrigger as AlertDialogTriggerPrimitive } from "@ui-sdk/react/alert-dialog";
import type { ComponentProps } from "react";

type AlertDialogTriggerProps = ComponentProps<typeof AlertDialogTriggerPrimitive>;

export function AlertDialogTrigger(props: AlertDialogTriggerProps) {
  return <AlertDialogTriggerPrimitive {...props} />;
}
