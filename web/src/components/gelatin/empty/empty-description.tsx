import { proseLink } from "@/components/gelatin/styles/prose-link";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

const emptyDescription = tv({ extend: proseLink, base: "text-sm/relaxed text-muted-foreground" });

type EmptyDescriptionProps = PartProps<"p">;

export function EmptyDescription({ className, render, ...props }: EmptyDescriptionProps) {
  return renderElement(
    "p",
    {
      ...props,
      "data-slot": "empty-description",
      className: emptyDescription({ className: resolveClassName(className, {}) }),
    },
    render,
  );
}
