import { itemIcon } from "@/components/gelatin/styles/item-icon";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { TabsTabIcon as TabsTabIconPrimitive } from "@ui-sdk/react/tabs";
import type { ComponentProps } from "react";

type TabsTriggerIconProps = ComponentProps<typeof TabsTabIconPrimitive>;

export function TabsTriggerIcon({ className, ...props }: TabsTriggerIconProps) {
  return (
    <TabsTabIconPrimitive
      className={(state) => {
        return itemIcon({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
