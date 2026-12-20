import { modalText } from "@/components/gelatin/styles/modal-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { AlertDialogDescription as AlertDialogDescriptionPrimitive } from "@ui-sdk/react/alert-dialog";
import type { ComponentProps } from "react";

type AlertDialogDescriptionProps = ComponentProps<typeof AlertDialogDescriptionPrimitive>;

export function AlertDialogDescription({ className, ...props }: AlertDialogDescriptionProps) {
  return (
    <AlertDialogDescriptionPrimitive
      className={(state) => {
        return modalText({ layout: "dialog" }).description({
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
