import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

type EmptyContentProps = PartProps<"div">;

export function EmptyContent({ className, render, ...props }: EmptyContentProps) {
  return renderElement(
    "div",
    {
      ...props,
      "data-slot": "empty-content",
      className: cn(
        "flex w-full max-w-sm min-w-0 flex-col items-center gap-4 text-sm text-balance",
        resolveClassName(className, {}),
      ),
    },
    render,
  );
}
