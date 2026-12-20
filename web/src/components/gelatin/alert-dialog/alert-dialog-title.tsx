import { modalText } from "@/components/gelatin/styles/modal-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { AlertDialogTitle as AlertDialogTitlePrimitive } from "@ui-sdk/react/alert-dialog";
import type { ComponentProps } from "react";

type AlertDialogTitleProps = ComponentProps<typeof AlertDialogTitlePrimitive>;

export function AlertDialogTitle({ className, ...props }: AlertDialogTitleProps) {
  return (
    <AlertDialogTitlePrimitive
      className={(state) => {
        return modalText({ layout: "dialog" }).title({
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
