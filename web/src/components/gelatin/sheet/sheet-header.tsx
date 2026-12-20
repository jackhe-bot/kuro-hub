import { modalText } from "@/components/gelatin/styles/modal-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type SheetHeaderProps = PartProps<"div">;

export function SheetHeader({ className: classNameProp, render, ...props }: SheetHeaderProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "sheet-header",
      className: modalText({ layout: "sheet" }).header({ className }),
      ...props,
    },
    render,
  );
}
