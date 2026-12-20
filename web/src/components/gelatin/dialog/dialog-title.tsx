import { modalText } from "@/components/gelatin/styles/modal-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { DialogTitle as DialogTitlePrimitive } from "@ui-sdk/react/dialog";
import type { ComponentProps } from "react";

type DialogTitleProps = ComponentProps<typeof DialogTitlePrimitive>;

export function DialogTitle({ className, ...props }: DialogTitleProps) {
  return (
    <DialogTitlePrimitive
      className={(state) => {
        return modalText({ layout: "dialog" }).title({
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
