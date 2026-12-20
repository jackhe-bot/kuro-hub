import { AlertDialog as AlertDialogPrimitive } from "@ui-sdk/react/alert-dialog";
import type { ComponentProps } from "react";

type AlertDialogProps = ComponentProps<typeof AlertDialogPrimitive>;

export function AlertDialog(props: AlertDialogProps) {
  return <AlertDialogPrimitive {...props} />;
}
