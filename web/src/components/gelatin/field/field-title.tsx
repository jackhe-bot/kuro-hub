import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type FieldTitleProps = PartProps<"div">;

export function FieldTitle({ className: classNameProp, render, ...props }: FieldTitleProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "field-title",
      className: cn(
        "flex w-fit items-center gap-2 text-sm leading-snug font-medium group-data-disabled/field:opacity-50",
        className,
      ),
      ...props,
    },
    render,
  );
}
