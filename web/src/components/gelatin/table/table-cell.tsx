import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type TableCellProps = PartProps<"td">;

export function TableCell({ className: classNameProp, render, ...props }: TableCellProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "td",
    {
      "data-slot": "table-cell",
      className: cn(
        "px-3 py-2.5 align-middle whitespace-nowrap has-data-[slot=checkbox]:pe-0",
        className,
      ),
      ...props,
    },
    render,
  );
}
