import { modalText } from "@/components/gelatin/styles/modal-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { DrawerTitle } from "@ui-sdk/react/drawer";
import type { ComponentProps } from "react";

type SheetTitleProps = ComponentProps<typeof DrawerTitle>;

export function SheetTitle({ className, ...props }: SheetTitleProps) {
  return (
    <DrawerTitle
      className={(state) => {
        return modalText({ layout: "sheet" }).title({
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
