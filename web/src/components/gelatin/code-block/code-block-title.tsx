import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

type CodeBlockTitleProps = PartProps<"figcaption">;

export function CodeBlockTitle({ className, render, ...props }: CodeBlockTitleProps) {
  return renderElement(
    "figcaption",
    {
      ...props,
      "data-slot": "code-block-title",
      className: cn(
        "min-w-0 flex-1 truncate text-sm leading-5 font-medium",
        resolveClassName(className, {}),
      ),
    },
    render,
  );
}
