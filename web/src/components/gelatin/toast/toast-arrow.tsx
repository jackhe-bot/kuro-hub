import { popupArrow } from "@/components/gelatin/styles/popup-arrow";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type ToastArrowProps = PartProps<"span">;

export function ToastArrow({ className, render, ...props }: ToastArrowProps) {
  return renderElement(
    "span",
    {
      ...props,
      "aria-hidden": true,
      "data-slot": "toast-arrow",
      className: popupArrow({ tone: "tooltip", className: resolveClassName(className, {}) }),
    },
    render,
  );
}
