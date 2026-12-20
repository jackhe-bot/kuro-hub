import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import type { ComponentProps } from "react";

import { SidebarSeparator } from "./sidebar-separator";

type SidebarRailSeparatorProps = ComponentProps<typeof SidebarSeparator>;

export function SidebarRailSeparator({ className, ...props }: SidebarRailSeparatorProps) {
  return (
    <SidebarSeparator
      className={(state) => cn("mx-auto sidebar-fold-rail w-6", resolveClassName(className, state))}
      {...props}
    />
  );
}
