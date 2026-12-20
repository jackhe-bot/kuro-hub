import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type FieldContentProps = PartProps<"div">;

export function FieldContent({ className: classNameProp, render, ...props }: FieldContentProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "field-content",
      className: cn("group/field-content flex flex-1 flex-col gap-1.5 leading-snug", className),
      ...props,
    },
    render,
  );
}
