"use client";

import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { useMessages } from "@/components/gelatin/controls/messages";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { cn } from "@/components/gelatin/styles/cn";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { Pagination as PaginationPrimitive } from "@ui-sdk/react/pagination";
import type { ComponentProps } from "react";

import { paginationMessages } from "./pagination-messages";

type PaginationProps = ComponentProps<typeof PaginationPrimitive> & {
  appearance?: Appearance;
  size?: ControlSize;
};

export function Pagination({ appearance, size, className, ...props }: PaginationProps) {
  const messages = useMessages("pagination", paginationMessages);
  return (
    <ControlsProvider appearance={appearance} size={size}>
      <PaginationPrimitive
        aria-label={messages.label}
        className={(state) => {
          return cn("mx-auto flex w-full justify-center", resolveClassName(className, state));
        }}
        {...props}
      />
    </ControlsProvider>
  );
}
