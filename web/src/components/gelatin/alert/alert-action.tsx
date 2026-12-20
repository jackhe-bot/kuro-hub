import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type AlertActionProps = PartProps<"div">;

export function AlertAction({ className: classNameProp, render, ...props }: AlertActionProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "alert-action",
      className: cn("absolute end-2 top-2 flex items-center gap-1", className),
      ...props,
    },
    render,
  );
}
