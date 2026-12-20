import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type DataListLabelProps = PartProps<"dt">;

export function DataListLabel({ className, render, ...props }: DataListLabelProps) {
  return renderElement(
    "dt",
    { ...props, "data-slot": "data-list-label", className: resolveClassName(className, {}) },
    render,
  );
}
