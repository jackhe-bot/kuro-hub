import { proseLink } from "@/components/gelatin/styles/prose-link";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

const alertDescription = tv({
  extend: proseLink,
  base: "col-start-2 grid justify-items-start gap-1 text-sm text-balance text-muted-foreground md:text-pretty [&_p]:leading-relaxed",
});

type AlertDescriptionProps = PartProps<"div">;

export function AlertDescription({
  className: classNameProp,
  render,
  ...props
}: AlertDescriptionProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    { "data-slot": "alert-description", className: alertDescription({ className }), ...props },
    render,
  );
}
