import { Badge } from "@/components/gelatin/badge/badge";
import type { ComponentProps } from "react";

import { SidebarMenuBadge } from "./sidebar-menu-badge";

type SidebarCountProps = Omit<ComponentProps<typeof SidebarMenuBadge>, "variant"> &
  Readonly<{
    tone?: "total" | "plain" | "info" | "success" | "warning" | "destructive" | "outline";
  }>;

export function SidebarCount({ tone = "total", children, ...props }: SidebarCountProps) {
  if (tone === "total" || tone === "plain") {
    return (
      <SidebarMenuBadge variant={tone === "total" ? "total" : "default"} {...props}>
        {children}
      </SidebarMenuBadge>
    );
  }
  return (
    <SidebarMenuBadge {...props}>
      <Badge variant={tone} className="tabular-nums">
        {children}
      </Badge>
    </SidebarMenuBadge>
  );
}
