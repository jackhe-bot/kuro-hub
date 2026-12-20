"use client";

import { type PartProps, usePart } from "@ui-sdk/react/primitive";
import { use } from "react";

import { TabsReorderContext } from "./tabs-reorder-context";

type TabsReorderItemProps = Omit<PartProps<"button">, "value"> & {
  value: string;
  locked?: boolean;
};

export function TabsReorderItem({ value, locked, ...props }: TabsReorderItemProps) {
  const context = use(TabsReorderContext);
  if (context === null) {
    throw new Error("TabsReorderItem must be inside a TabsList with an order.");
  }
  return usePart(
    context.handle,
    "item",
    { value, locked, disabled: props.disabled === true },
    props,
    "button",
  );
}
