"use client";

import type { ComponentProps, ReactNode } from "react";

import { useSidebarControls } from "./sidebar-context";
import { useSidebarWithin } from "./sidebar-current-store";
import { SidebarMenuButton } from "./sidebar-menu-button";
import { SidebarMenuItem } from "./sidebar-menu-item";

const NO_IDS: readonly string[] = [];

type SidebarRailRowProps = Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "isActive" | "tooltip" | "onClick" | "render"
> &
  Readonly<{
    label: string;
    children: ReactNode;
    ids?: readonly string[];
    href?: string;
  }>;

export function SidebarRailRow({
  label,
  children,
  ids = NO_IDS,
  href,
  ...props
}: SidebarRailRowProps) {
  const within = useSidebarWithin(ids);
  const { setOpen } = useSidebarControls();
  return (
    <SidebarMenuItem className="sidebar-fold-rail">
      {href === undefined ? (
        <SidebarMenuButton
          isActive={within}
          tooltip={label}
          onClick={() => {
            setOpen(true);
          }}
          {...props}
        >
          {children}
          <span>{label}</span>
        </SidebarMenuButton>
      ) : (
        <SidebarMenuButton isActive={within} tooltip={label} render={<a href={href} />} {...props}>
          {children}
          <span>{label}</span>
        </SidebarMenuButton>
      )}
    </SidebarMenuItem>
  );
}
