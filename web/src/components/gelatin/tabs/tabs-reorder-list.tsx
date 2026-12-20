"use client";

import { useMessages } from "@/components/gelatin/controls/messages";
import { usePageLocale } from "@/components/gelatin/hooks/use-page-locale";
import { usePrimitive } from "@ui-sdk/react/primitive";
import { type ReactNode, useId } from "react";

import { TabsListFrame, type TabsListFrameProps } from "./tabs-list-frame";
import { tabsMessages } from "./tabs-messages";
import { TabsReorderContext } from "./tabs-reorder-context";
import { tabsReorder, type TabsReorderOptions } from "./tabs-reorder-primitive";
import { TabsReorderRoot } from "./tabs-reorder-root";

export type TabsReorderListProps = Omit<TabsListFrameProps, "children"> &
  Pick<TabsReorderOptions, "order" | "defaultOrder" | "onOrderChange" | "controller"> & {
    children?: ReactNode | ((order: readonly string[]) => ReactNode);
  };

export function TabsReorderList({
  order,
  defaultOrder,
  onOrderChange,
  controller,
  variant = "default",
  children,
  ...props
}: TabsReorderListProps) {
  const messages = useMessages("tabs", tabsMessages);
  const locale = usePageLocale();
  const instructions = useId();
  const handle = usePrimitive(tabsReorder, {
    order,
    defaultOrder,
    onOrderChange,
    controller,
    messages,
    locale,
    instructions,
  });
  const context = { handle, variant };
  return (
    <TabsReorderContext value={context}>
      <TabsListFrame
        variant={variant}
        renderRoot={(indicator) => {
          return <TabsReorderRoot items={children} indicator={indicator} />;
        }}
        {...props}
      />
      <span id={instructions} hidden>
        {messages.instructions}
      </span>
    </TabsReorderContext>
  );
}
