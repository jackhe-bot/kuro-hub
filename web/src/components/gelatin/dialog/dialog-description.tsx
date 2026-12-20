import { modalText } from "@/components/gelatin/styles/modal-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { DialogDescription as DialogDescriptionPrimitive } from "@ui-sdk/react/dialog";
import type { ComponentProps } from "react";

type DialogDescriptionProps = ComponentProps<typeof DialogDescriptionPrimitive>;

export function DialogDescription({ className, ...props }: DialogDescriptionProps) {
  return (
    <DialogDescriptionPrimitive
      className={(state) => {
        return modalText({ layout: "dialog" }).description({
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
