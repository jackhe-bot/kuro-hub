import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import type { TileSize } from "@/components/gelatin/styles/tile";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { RadioGroupTileSizeContext } from "./radio-group-tile-context";

type RadioGroupTileListProps = PartProps<"div"> & {
  size?: TileSize;
};

export function RadioGroupTileList({
  size = "default",
  className,
  render,
  ...props
}: RadioGroupTileListProps) {
  return (
    <RadioGroupTileSizeContext value={size}>
      {renderElement(
        "div",
        {
          ...props,
          "data-slot": "radio-group-tile-list",
          "data-size": size,
          className: cn(
            "flex flex-wrap items-start gap-x-2 gap-y-3 hit-area-row",
            resolveClassName(className, {}),
          ),
        },
        render,
      )}
    </RadioGroupTileSizeContext>
  );
}
