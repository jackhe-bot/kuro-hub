"use client";

import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { DotsThreeIcon } from "@phosphor-icons/react/ssr";
import { PaginationEllipsis as PaginationEllipsisPrimitive } from "@ui-sdk/react/pagination";
import type { ComponentProps } from "react";

const paginationEllipsis = tv({
  base: "flex items-center justify-center text-muted-foreground",
  variants: {
    size: {
      xs: "size-6 [&>svg]:size-3",
      sm: "size-8 [&>svg]:size-4",
      default: "size-9 [&>svg]:size-4",
      lg: "size-10 [&>svg]:size-4",
      xl: "size-11 [&>svg]:size-5",
    },
  },
  defaultVariants: { size: "default" },
});

type PaginationEllipsisProps = ComponentProps<typeof PaginationEllipsisPrimitive> & {
  size?: ControlSize;
};

export function PaginationEllipsis({
  size: sizeProp,
  className,
  children,
  ...props
}: PaginationEllipsisProps) {
  const size = useControlSize(sizeProp);
  return (
    <PaginationEllipsisPrimitive
      className={(state) => {
        return paginationEllipsis({ size, className: resolveClassName(className, state) });
      }}
      {...props}
    >
      {children ?? <DotsThreeIcon weight="bold" />}
    </PaginationEllipsisPrimitive>
  );
}
