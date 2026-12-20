"use client";

import { type PartProps, usePart } from "@ui-sdk/react/primitive";
import { Fragment, type ReactElement, type ReactNode, use } from "react";

import { TabsReorderContext } from "./tabs-reorder-context";
import { TabsReorderOverlay } from "./tabs-reorder-overlay";

type TabsReorderRootProps = PartProps<"div"> & {
  items?: ReactNode | ((order: readonly string[]) => ReactNode);
  indicator: ReactElement;
};

export function TabsReorderRoot({ items, indicator, ...props }: TabsReorderRootProps) {
  const context = use(TabsReorderContext);
  if (context === null) {
    throw new Error("TabsReorderRoot must be inside a TabsList with an order.");
  }
  return usePart(
    context.handle,
    "root",
    {},
    {
      ...props,
      children: (state) => {
        return (
          <>
            <Fragment key={state.order.join("\n")}>{indicator}</Fragment>
            {typeof items === "function" ? items(state.order) : items}
            <TabsReorderOverlay />
          </>
        );
      },
    },
    "div",
  );
}
