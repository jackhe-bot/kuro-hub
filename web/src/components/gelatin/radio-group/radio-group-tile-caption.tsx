import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tile } from "@/components/gelatin/styles/tile";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type RadioGroupTileCaptionProps = PartProps<"span">;

export function RadioGroupTileCaption({ className, render, ...props }: RadioGroupTileCaptionProps) {
  return renderElement(
    "span",
    {
      ...props,
      "data-slot": "radio-group-tile-caption",
      className: tile().caption({ className: resolveClassName(className, {}) }),
    },
    render,
  );
}
