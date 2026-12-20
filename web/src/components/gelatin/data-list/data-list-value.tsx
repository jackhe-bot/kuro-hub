import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type DataListValueProps = PartProps<"dd">;

export function DataListValue({ className, render, ...props }: DataListValueProps) {
  return renderElement(
    "dd",
    { ...props, "data-slot": "data-list-value", className: resolveClassName(className, {}) },
    render,
  );
}
