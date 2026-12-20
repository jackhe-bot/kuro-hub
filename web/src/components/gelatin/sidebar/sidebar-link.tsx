"use client";

import type { ComponentProps } from "react";

import { SidebarCurrentLink } from "./sidebar-current-link";
import { SidebarMenuButton } from "./sidebar-menu-button";
import { SidebarWithinLink } from "./sidebar-within-link";

type SidebarLinkProps = Omit<ComponentProps<typeof SidebarMenuButton>, "isActive" | "render"> &
  Readonly<{
    id?: string;
    href: string;
    withinIds?: readonly string[];
  }>;

export function SidebarLink({ id, href, withinIds, ...props }: SidebarLinkProps) {
  if (id === undefined) {
    return <SidebarMenuButton render={<a href={href} />} {...props} />;
  }
  if (withinIds !== undefined) {
    return <SidebarWithinLink id={id} href={href} withinIds={withinIds} {...props} />;
  }
  return <SidebarCurrentLink id={id} href={href} {...props} />;
}
