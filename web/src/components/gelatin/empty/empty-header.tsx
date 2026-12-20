import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

type EmptyHeaderProps = PartProps<"div">;

export function EmptyHeader({ className, render, ...props }: EmptyHeaderProps) {
  return renderElement(
    "div",
    {
      ...props,
      "data-slot": "empty-header",
      className: cn(
        "flex max-w-sm flex-col items-center gap-2 text-center",
        resolveClassName(className, {}),
      ),
    },
    render,
  );
}
