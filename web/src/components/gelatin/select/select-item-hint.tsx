import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type SelectItemHintProps = PartProps<"span">;

export function SelectItemHint({ className, render, ...props }: SelectItemHintProps) {
  return renderElement(
    "span",
    {
      ...props,
      "data-slot": "select-item-hint",
      className: cn(
        "ms-auto shrink-0 ps-2 text-2xs text-muted-foreground in-data-selected:hidden",
        resolveClassName(className, {}),
      ),
    },
    render,
  );
}
