"use client";

import { DropdownMenuContent } from "@/components/gelatin/dropdown-menu/dropdown-menu-content";
import type { ComponentProps } from "react";

import { useSidebar } from "./sidebar-context";

type SidebarSwitcherMenuContentProps = ComponentProps<typeof DropdownMenuContent>;

export function SidebarSwitcherMenuContent(props: SidebarSwitcherMenuContentProps) {
  const { isMobile, state } = useSidebar();
  return (
    <DropdownMenuContent
      data-part="sidebar-switcher-menu-content"
      side={!isMobile && state === "collapsed" ? "end" : "bottom"}
      align="start"
      {...props}
    />
  );
}
