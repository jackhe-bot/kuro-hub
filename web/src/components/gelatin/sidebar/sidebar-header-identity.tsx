import type { ReactNode } from "react";

import { SidebarMenuItem } from "./sidebar-menu-item";
import { SidebarMenu } from "./sidebar-menu";

type SidebarHeaderIdentityProps = Readonly<{ children: ReactNode }>;

export function SidebarHeaderIdentity({ children }: SidebarHeaderIdentityProps) {
  return (
    <SidebarMenu className="min-w-8 flex-1">
      <SidebarMenuItem>{children}</SidebarMenuItem>
    </SidebarMenu>
  );
}
