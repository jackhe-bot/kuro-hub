import { modalText } from "@/components/gelatin/styles/modal-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { DrawerDescription } from "@ui-sdk/react/drawer";
import type { ComponentProps } from "react";

type SheetDescriptionProps = ComponentProps<typeof DrawerDescription>;

export function SheetDescription({ className, ...props }: SheetDescriptionProps) {
  return (
    <DrawerDescription
      className={(state) => {
        return modalText({ layout: "sheet" }).description({
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
