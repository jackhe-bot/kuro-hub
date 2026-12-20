import { modalText } from "@/components/gelatin/styles/modal-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type AlertDialogFooterProps = PartProps<"div">;

export function AlertDialogFooter({
  className: classNameProp,
  render,
  ...props
}: AlertDialogFooterProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "alert-dialog-footer",
      className: modalText({ layout: "dialog" }).footer({
        className: [
          "group-data-[size=sm]/alert-dialog-content:grid group-data-[size=sm]/alert-dialog-content:grid-cols-2",
          className,
        ],
      }),
      ...props,
    },
    render,
  );
}
