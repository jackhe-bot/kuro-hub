import { modalText } from "@/components/gelatin/styles/modal-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type SheetFooterProps = PartProps<"div">;

export function SheetFooter({ className: classNameProp, render, ...props }: SheetFooterProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "sheet-footer",
      className: modalText({ layout: "sheet" }).footer({ className }),
      ...props,
    },
    render,
  );
}
