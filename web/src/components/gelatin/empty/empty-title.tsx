import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

type EmptyTitleProps = PartProps<"div">;

export function EmptyTitle({ className, render, ...props }: EmptyTitleProps) {
  return renderElement(
    "div",
    {
      ...props,
      "data-slot": "empty-title",
      className: cn("text-lg font-medium tracking-tight", resolveClassName(className, {})),
    },
    render,
  );
}
