import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type TableHeadProps = PartProps<"th">;

export function TableHead({ className: classNameProp, render, ...props }: TableHeadProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "th",
    {
      "data-slot": "table-head",
      className: cn(
        "h-9 px-3 text-start align-middle text-xs font-medium whitespace-nowrap text-muted-foreground has-data-[slot=checkbox]:pe-0",
        className,
      ),
      ...props,
    },
    render,
  );
}
