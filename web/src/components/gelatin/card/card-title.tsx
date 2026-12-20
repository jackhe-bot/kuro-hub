import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type CardTitleProps = PartProps<"div">;

export function CardTitle({ className: classNameProp, render, ...props }: CardTitleProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      className: cn("leading-none font-semibold group-data-[size=sm]/card:text-sm", className),
      ...props,
      "data-slot": "card-title",
    },
    render,
  );
}
