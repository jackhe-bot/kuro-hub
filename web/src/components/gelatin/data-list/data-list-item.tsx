import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type DataListItemProps = PartProps<"div">;

export function DataListItem({ className, render, ...props }: DataListItemProps) {
  return renderElement(
    "div",
    { ...props, "data-slot": "data-list-item", className: resolveClassName(className, {}) },
    render,
  );
}
