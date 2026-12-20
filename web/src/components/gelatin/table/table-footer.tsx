import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type TableFooterProps = PartProps<"tfoot">;

export function TableFooter({ className: classNameProp, render, ...props }: TableFooterProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "tfoot",
    {
      "data-slot": "table-footer",
      className: cn(
        "font-medium [&>tr>*]:relative [&>tr>*]:border-b-0 [&>tr>*]:pt-3.5 [&>tr>*]:before:absolute [&>tr>*]:before:inset-x-0 [&>tr>*]:before:top-1 [&>tr>*]:before:bottom-0 [&>tr>*]:before:-z-10 [&>tr>*]:before:bg-muted/60 group-data-[appearance=native]/table:[&>tr>*]:before:hidden [&>tr>*:first-child]:before:rounded-s-lg [&>tr>*:last-child]:before:rounded-e-lg hover:[&>tr>td]:bg-transparent",
        className,
      ),
      ...props,
    },
    render,
  );
}
