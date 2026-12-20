"use client";

import type { ReactNode } from "react";

import type { TabsListFrameProps } from "./tabs-list-frame";
import { TabsListFrame } from "./tabs-list-frame";
import { TabsReorderList } from "./tabs-reorder-list";
import type { TabsReorderOptions } from "./tabs-reorder-primitive";

type TabsListProps = Omit<TabsListFrameProps, "children"> &
  Pick<TabsReorderOptions, "order" | "defaultOrder" | "onOrderChange" | "controller"> & {
    children?: ReactNode | ((order: readonly string[]) => ReactNode);
  };

const NO_ORDER: readonly string[] = [];

export function TabsList({
  order,
  defaultOrder,
  onOrderChange,
  controller,
  children,
  ...props
}: TabsListProps) {
  if (order === undefined && defaultOrder === undefined) {
    return (
      <TabsListFrame {...props}>
        {typeof children === "function" ? children(NO_ORDER) : children}
      </TabsListFrame>
    );
  }
  return (
    <TabsReorderList
      order={order}
      defaultOrder={defaultOrder}
      onOrderChange={onOrderChange}
      controller={controller}
      {...props}
    >
      {children}
    </TabsReorderList>
  );
}
