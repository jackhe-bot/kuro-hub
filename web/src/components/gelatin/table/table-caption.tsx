import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type TableCaptionProps = PartProps<"caption">;

export function TableCaption({ className: classNameProp, render, ...props }: TableCaptionProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "caption",
    {
      "data-slot": "table-caption",
      className: cn("px-3 pt-3 text-start text-sm text-muted-foreground", className),
      ...props,
    },
    render,
  );
}
