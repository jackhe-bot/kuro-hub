import type { PrimitiveHandle } from "@ui-sdk/react/primitive";
import { createContext } from "react";

import type { tabsReorder } from "./tabs-reorder-primitive";

export type TabsReorderContextValue = Readonly<{
  handle: PrimitiveHandle<typeof tabsReorder>;
  variant: "default" | "line";
}>;

export const TabsReorderContext = createContext<TabsReorderContextValue | null>(null);
