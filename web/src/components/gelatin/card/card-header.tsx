import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type CardHeaderProps = PartProps<"div">;

export function CardHeader({ className: classNameProp, render, ...props }: CardHeaderProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      className: cn(
        "@container/card-header grid auto-rows-min grid-cols-[minmax(0,1fr)] grid-rows-[auto_auto] items-start gap-2 px-(--card-spacing) has-data-[slot=card-action]:grid-cols-[minmax(0,1fr)_auto] [.border-b]:pb-(--card-spacing)",
        className,
      ),
      ...props,
      "data-slot": "card-header",
    },
    render,
  );
}
