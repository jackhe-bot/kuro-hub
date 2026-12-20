import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type ToastContentProps = PartProps<"div">;

export function ToastContent({ className: classNameProp, render, ...props }: ToastContentProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "toast-content",
      className: cn("flex min-w-0 flex-1 flex-col gap-0.5", className),
      ...props,
    },
    render,
  );
}
