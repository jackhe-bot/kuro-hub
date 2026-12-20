import { modalText } from "@/components/gelatin/styles/modal-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type DialogHeaderProps = PartProps<"div">;

export function DialogHeader({ className: classNameProp, render, ...props }: DialogHeaderProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "dialog-header",
      className: modalText({ layout: "dialog" }).header({ className }),
      ...props,
    },
    render,
  );
}
