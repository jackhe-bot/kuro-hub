"use client";

import { CollapsibleChevron } from "@/components/gelatin/collapsible/collapsible-chevron";
import { CollapsibleTrigger } from "@/components/gelatin/collapsible/collapsible-trigger";
import type { ComponentProps, ReactNode } from "react";

import { SidebarMenuButton } from "./sidebar-menu-button";

type SidebarBranchTriggerProps = Omit<ComponentProps<typeof SidebarMenuButton>, "render"> &
  Readonly<{
    chevron?: "start" | "end";
    children?: ReactNode;
  }>;

export function SidebarBranchTrigger({
  chevron = "end",
  children,
  ...props
}: SidebarBranchTriggerProps) {
  return (
    <CollapsibleTrigger render={<SidebarMenuButton {...props} />}>
      {chevron === "start" ? <CollapsibleChevron direction="end" /> : null}
      {children}
      {chevron === "end" ? <CollapsibleChevron direction="end" className="ms-auto" /> : null}
    </CollapsibleTrigger>
  );
}
