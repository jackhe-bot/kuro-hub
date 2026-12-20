"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tile, type TileSize } from "@/components/gelatin/styles/tile";
import { Radio } from "@ui-sdk/react/radio";
import { type ComponentProps, use } from "react";

import { RadioGroupTileSizeContext } from "./radio-group-tile-context";

type RadioGroupTileProps = ComponentProps<typeof Radio> & {
  size?: TileSize;
};

export function RadioGroupTile({ size: sizeProp, className, ...props }: RadioGroupTileProps) {
  const listSize = use(RadioGroupTileSizeContext);
  const size = sizeProp ?? listSize;
  return (
    <RadioGroupTileSizeContext value={size}>
      <Radio
        data-size={size}
        className={(state) => {
          return tile({ size }).root({ className: resolveClassName(className, state) });
        }}
        {...props}
      />
    </RadioGroupTileSizeContext>
  );
}
