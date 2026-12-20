import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { TabsPanel } from "@ui-sdk/react/tabs";
import type { ComponentProps } from "react";

type TabsContentProps = ComponentProps<typeof TabsPanel>;

export function TabsContent({ className, ...props }: TabsContentProps) {
  return (
    <TabsPanel
      className={(state) => {
        return cn("flex-1 outline-none", resolveClassName(className, state));
      }}
      {...props}
    />
  );
}
