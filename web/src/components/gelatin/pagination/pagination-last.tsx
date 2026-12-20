"use client";

import { useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CaretDoubleRightIcon } from "@phosphor-icons/react/ssr";
import { PaginationLast as PaginationLastPrimitive } from "@ui-sdk/react/pagination";
import type { ComponentProps } from "react";

import { paginationButton } from "./pagination-button";
import { paginationMessages } from "./pagination-messages";

type PaginationLastProps = ComponentProps<typeof PaginationLastPrimitive> & {
  appearance?: Appearance;
  size?: ControlSize;
};

export function PaginationLast({
  appearance: appearanceProp,
  size: sizeProp,
  className,
  children,
  ...props
}: PaginationLastProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  const messages = useMessages("pagination", paginationMessages);
  return (
    <PaginationLastPrimitive
      aria-label={messages.last}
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
      {children ?? <CaretDoubleRightIcon aria-hidden className="rtl:-scale-x-100" />}
    </PaginationLastPrimitive>
  );
}
