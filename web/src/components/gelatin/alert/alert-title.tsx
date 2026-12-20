import { proseLink } from "@/components/gelatin/styles/prose-link";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

const alertTitle = tv({
  extend: proseLink,
  base: "col-start-2 min-h-4 leading-5 font-medium tracking-tight text-pretty",
});

type AlertTitleProps = PartProps<"div">;

export function AlertTitle({ className: classNameProp, render, ...props }: AlertTitleProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    { "data-slot": "alert-title", className: alertTitle({ className }), ...props },
    render,
  );
}
