import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type AlertDialogMediaProps = PartProps<"div">;

export function AlertDialogMedia({
  className: classNameProp,
  render,
  ...props
}: AlertDialogMediaProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "alert-dialog-media",
      className: cn(
        "mb-2 inline-flex size-12 items-center justify-center rounded-lg bg-muted text-muted-foreground [&_svg:not([class*='size-'])]:size-6",
        className,
      ),
      ...props,
    },
    render,
  );
}
