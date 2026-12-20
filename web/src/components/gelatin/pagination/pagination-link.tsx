"use client";

import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { PaginationLink as PaginationLinkPrimitive } from "@ui-sdk/react/pagination";
import type { ComponentProps } from "react";

import { paginationButton } from "./pagination-button";

type PaginationLinkProps = ComponentProps<typeof PaginationLinkPrimitive> & {
  appearance?: Appearance;
  size?: ControlSize;
};

export function PaginationLink({
  appearance: appearanceProp,
  size: sizeProp,
  className,
  ...props
}: PaginationLinkProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  return (
    <PaginationLinkPrimitive
      className={(state) => {
        return paginationButton({
          size,
          appearance,
          current: state.current,
          square: true,
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
