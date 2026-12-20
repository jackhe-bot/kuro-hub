import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type CardActionProps = PartProps<"div">;

export function CardAction({ className: classNameProp, render, ...props }: CardActionProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      className: cn("col-start-2 row-span-2 row-start-1 self-start justify-self-end", className),
      ...props,
      "data-slot": "card-action",
    },
    render,
  );
}
