"use client";

import { DndCopy } from "@/components/gelatin/dnd/dnd-copy";
import { usePart } from "@ui-sdk/react/primitive";
import { use } from "react";

import { TabsReorderContext } from "./tabs-reorder-context";

export function TabsReorderOverlay() {
  const context = use(TabsReorderContext);
  if (context === null) {
    throw new Error("TabsReorderOverlay must be inside a TabsList with an order.");
  }
  const { api } = context.handle;
  return usePart(
    context.handle,
    "overlay",
    {},
    {
      children: (state) => {
        const { active } = state;
        return active === null ? null : <DndCopy key={active} active={active} copy={api.copy} />;
      },
    },
    "div",
  );
}
