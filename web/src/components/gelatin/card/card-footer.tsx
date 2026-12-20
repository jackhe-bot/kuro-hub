import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type CardFooterProps = PartProps<"div">;

export function CardFooter({ className: classNameProp, render, ...props }: CardFooterProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      className: cn(
        "flex items-center px-(--card-spacing) [.border-t]:pt-(--card-spacing)",
        className,
      ),
      ...props,
      "data-slot": "card-footer",
    },
    render,
  );
}
