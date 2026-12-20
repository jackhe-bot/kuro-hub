import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type CardContentProps = PartProps<"div">;

export function CardContent({ className: classNameProp, render, ...props }: CardContentProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    { className: cn("px-(--card-spacing)", className), ...props, "data-slot": "card-content" },
    render,
  );
}
