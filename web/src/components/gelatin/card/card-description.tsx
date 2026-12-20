import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type CardDescriptionProps = PartProps<"div">;

export function CardDescription({
  className: classNameProp,
  render,
  ...props
}: CardDescriptionProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      className: cn("text-sm text-muted-foreground", className),
      ...props,
      "data-slot": "card-description",
    },
    render,
  );
}
