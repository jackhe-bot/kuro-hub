import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { Tabs as TabsPrimitive } from "@ui-sdk/react/tabs";
import type { ComponentProps } from "react";

type TabsProps = ComponentProps<typeof TabsPrimitive>;

export function Tabs({ className, ...props }: TabsProps) {
  return (
    <TabsPrimitive
      className={(state) => {
        return cn(
          "group/tabs flex gap-2 data-[orientation=horizontal]:flex-col",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
