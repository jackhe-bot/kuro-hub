import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type TableBodyProps = PartProps<"tbody">;

export function TableBody({ className: classNameProp, render, ...props }: TableBodyProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "tbody",
    {
      "data-slot": "table-body",
      className: cn("[&>tr:last-child>*]:border-b-0", className),
      ...props,
    },
    render,
  );
}
