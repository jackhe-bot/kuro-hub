import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import type { ComponentProps } from "react";

import { SidebarTrigger } from "./sidebar-trigger";

type SidebarRailTriggerProps = ComponentProps<typeof SidebarTrigger>;

export function SidebarRailTrigger({ className, ...props }: SidebarRailTriggerProps) {
  return (
    <SidebarTrigger
      variant="outline"
      data-part="sidebar-rail-trigger"
      className={(state) => {
        return cn(
          "sidebar-fold-rail size-8 text-sm font-semibold [--sidebar-fold-display:inline-flex] [&>svg]:size-4.5",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
