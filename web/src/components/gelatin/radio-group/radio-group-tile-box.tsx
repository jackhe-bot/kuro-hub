"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tile } from "@/components/gelatin/styles/tile";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";
import { use } from "react";

import { RadioGroupTileSizeContext } from "./radio-group-tile-context";

type RadioGroupTileBoxProps = PartProps<"span">;

export function RadioGroupTileBox({ className, render, ...props }: RadioGroupTileBoxProps) {
  const size = use(RadioGroupTileSizeContext);
  return renderElement(
    "span",
    {
      ...props,
      "data-slot": "radio-group-tile-box",
      className: tile({ size }).box({ className: resolveClassName(className, {}) }),
    },
    render,
  );
}
