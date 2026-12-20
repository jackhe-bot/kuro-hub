import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type DialogBodyProps = PartProps<"div">;

export function DialogBody({ className: classNameProp, render, ...props }: DialogBodyProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "dialog-body",
      className: cn(
        "-mx-6 min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-0.5 outline-none pointer-fine:overscroll-none",
        className,
      ),
      ...props,
    },
    render,
  );
}
