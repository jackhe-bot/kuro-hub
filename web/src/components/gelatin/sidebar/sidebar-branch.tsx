"use client";

import { Collapsible } from "@/components/gelatin/collapsible/collapsible";
import type { ComponentProps } from "react";

import { SidebarMenuItem } from "./sidebar-menu-item";

type SidebarBranchProps = ComponentProps<typeof Collapsible>;

export function SidebarBranch({ render, ...props }: SidebarBranchProps) {
  return <Collapsible render={render ?? <SidebarMenuItem />} {...props} />;
}
