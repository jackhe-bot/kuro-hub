import { modalText } from "@/components/gelatin/styles/modal-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type AlertDialogHeaderProps = PartProps<"div">;

export function AlertDialogHeader({
  className: classNameProp,
  render,
  ...props
}: AlertDialogHeaderProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "alert-dialog-header",
      className: modalText({ layout: "dialog" }).header({
        className: [
          "items-center sm:group-data-[size=default]/alert-dialog-content:items-start group-data-[size=sm]/alert-dialog-content:sm:text-center",
          className,
        ],
      }),
      ...props,
    },
    render,
  );
}
