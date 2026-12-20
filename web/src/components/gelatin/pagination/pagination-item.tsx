import { PaginationItem as PaginationItemPrimitive } from "@ui-sdk/react/pagination";
import type { ComponentProps } from "react";

type PaginationItemProps = ComponentProps<typeof PaginationItemPrimitive>;

export function PaginationItem(props: PaginationItemProps) {
  return <PaginationItemPrimitive {...props} />;
}
