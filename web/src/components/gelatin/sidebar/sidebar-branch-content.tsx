"use client";

import { CollapsibleContent } from "@/components/gelatin/collapsible/collapsible-content";
import type { ComponentProps } from "react";

import { SidebarMenuSub } from "./sidebar-menu-sub";

type SidebarBranchContentProps = ComponentProps<typeof SidebarMenuSub>;

export function SidebarBranchContent(props: SidebarBranchContentProps) {
  return (
    <CollapsibleContent>
      <SidebarMenuSub {...props} />
    </CollapsibleContent>
  );
}
