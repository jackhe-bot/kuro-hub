"use client";

import { useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CaretDoubleLeftIcon } from "@phosphor-icons/react/ssr";
import { PaginationFirst as PaginationFirstPrimitive } from "@ui-sdk/react/pagination";
import type { ComponentProps } from "react";

import { paginationButton } from "./pagination-button";
import { paginationMessages } from "./pagination-messages";

type PaginationFirstProps = ComponentProps<typeof PaginationFirstPrimitive> & {
  appearance?: Appearance;
  size?: ControlSize;
};

export function PaginationFirst({
  appearance: appearanceProp,
  size: sizeProp,
  className,
  children,
  ...props
}: PaginationFirstProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  const messages = useMessages("pagination", paginationMessages);
  return (
    <PaginationFirstPrimitive
      aria-label={messages.first}
      className={(state) => {
        return paginationButton({
          size,
          appearance,
          square: true,
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    >
      {children ?? <CaretDoubleLeftIcon aria-hidden className="rtl:-scale-x-100" />}
    </PaginationFirstPrimitive>
  );
}
