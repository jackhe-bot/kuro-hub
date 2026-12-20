import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type PopoverHeaderProps = PartProps<"div">;

export function PopoverHeader({ className: classNameProp, render, ...props }: PopoverHeaderProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "popover-header",
      className: cn("flex flex-col gap-1 text-sm", className),
      ...props,
    },
    render,
  );
}
