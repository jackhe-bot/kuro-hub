"use client";

import { useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CaretLeftIcon } from "@phosphor-icons/react/ssr";
import { PaginationPrevious as PaginationPreviousPrimitive } from "@ui-sdk/react/pagination";
import type { ComponentProps } from "react";

import { paginationButton } from "./pagination-button";
import { paginationMessages } from "./pagination-messages";

type PaginationPreviousProps = ComponentProps<typeof PaginationPreviousPrimitive> & {
  appearance?: Appearance;
  size?: ControlSize;
};

export function PaginationPrevious({
  appearance: appearanceProp,
  size: sizeProp,
  className,
  children,
  ...props
}: PaginationPreviousProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  const messages = useMessages("pagination", paginationMessages);
  return (
    <PaginationPreviousPrimitive
      className={(state) => {
        return paginationButton({
          size,
          appearance,
          square: false,
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    >
      {children ?? (
        <>
          <CaretLeftIcon aria-hidden className="rtl:-scale-x-100" />
          <span className="max-sm:sr-only">{messages.previous}</span>
        </>
      )}
    </PaginationPreviousPrimitive>
  );
}
