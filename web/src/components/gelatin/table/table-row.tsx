import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type TableRowProps = PartProps<"tr">;

export function TableRow({ className: classNameProp, render, ...props }: TableRowProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "tr",
    {
      "data-slot": "table-row",
      className: cn(
        "[&>*]:border-b [&>*]:border-border/60 [&>td]:transition-colors [&>td]:duration-(--duration-hover) [&>td]:ease-(--ease-hover)",
        "hover:[&>td]:bg-muted/40 aria-selected:[&>td]:bg-muted/70 data-selected:[&>td]:bg-muted/70",
        "group-data-[appearance=native]/table:[&>*]:border-b-0 group-data-[appearance=native]/table:[&>*:first-child]:rounded-s-lg group-data-[appearance=native]/table:[&>*:last-child]:rounded-e-lg",
        "[&[data-selected]:has(+tr[data-selected])>*]:rounded-ee-none [&[data-selected]:has(+tr[data-selected])>*]:rounded-es-none [[data-selected]+&[data-selected]>*]:rounded-ss-none [[data-selected]+&[data-selected]>*]:rounded-se-none",
        className,
      ),
      ...props,
    },
    render,
  );
}
