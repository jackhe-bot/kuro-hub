import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { segmentedTrack } from "@/components/gelatin/styles/segmented-track";
import { TabsTab } from "@ui-sdk/react/tabs";
import { type ComponentProps, use } from "react";

import { tabsOwnMarker } from "./tabs-own-marker-variants";
import { TabsReorderContext } from "./tabs-reorder-context";
import { TabsReorderItem } from "./tabs-reorder-item";
import { tabsReorderItem } from "./tabs-reorder-variants";

type TabsTriggerProps = ComponentProps<typeof TabsTab> & {
  locked?: boolean;
};

export function TabsTrigger({ className, locked, ...props }: TabsTriggerProps) {
  const reorder = use(TabsReorderContext);
  return (
    <TabsTab
      render={
        reorder === null ? undefined : <TabsReorderItem value={props.value} locked={locked} />
      }
      className={(state) => {
        return segmentedTrack().item({
          className: cn(
            "hit-area group-data-[orientation=vertical]/tabs:w-full group-data-[orientation=vertical]/tabs:justify-start",
            "group-data-[rounded=full]/tabs-list:rounded-full group-data-[size=lg]/tabs-list:px-3 group-data-[size=sm]/tabs-list:px-1.5",
            tabsOwnMarker(),
            reorder === null ? undefined : tabsReorderItem({ variant: reorder.variant }),
            resolveClassName(className, state),
          ),
        });
      }}
      {...props}
    />
  );
}
