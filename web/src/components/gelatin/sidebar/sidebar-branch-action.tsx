"use client";

import { CollapsibleChevron } from "@/components/gelatin/collapsible/collapsible-chevron";
import { CollapsibleTrigger } from "@/components/gelatin/collapsible/collapsible-trigger";

import { SidebarMenuAction } from "./sidebar-menu-action";

type SidebarBranchActionProps = Readonly<{
  label: string;
}>;

export function SidebarBranchAction({ label }: SidebarBranchActionProps) {
  return (
    <CollapsibleTrigger render={<SidebarMenuAction aria-label={label} />}>
      <CollapsibleChevron direction="end" />
    </CollapsibleTrigger>
  );
}
