"use client";

import { useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CaretRightIcon } from "@phosphor-icons/react/ssr";
import { PaginationNext as PaginationNextPrimitive } from "@ui-sdk/react/pagination";
import type { ComponentProps } from "react";

import { paginationButton } from "./pagination-button";
import { paginationMessages } from "./pagination-messages";

type PaginationNextProps = ComponentProps<typeof PaginationNextPrimitive> & {
  appearance?: Appearance;
  size?: ControlSize;
};

export function PaginationNext({
  appearance: appearanceProp,
  size: sizeProp,
  className,
  children,
  ...props
}: PaginationNextProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  const messages = useMessages("pagination", paginationMessages);
  return (
    <PaginationNextPrimitive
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
          <span className="max-sm:sr-only">{messages.next}</span>
          <CaretRightIcon aria-hidden className="rtl:-scale-x-100" />
        </>
      )}
    </PaginationNextPrimitive>
  );
}
