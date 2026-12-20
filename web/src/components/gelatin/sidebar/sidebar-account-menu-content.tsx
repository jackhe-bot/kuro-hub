"use client";

import { DropdownMenuContent } from "@/components/gelatin/dropdown-menu/dropdown-menu-content";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import type { ComponentProps } from "react";

import { useSidebar } from "./sidebar-context";

type SidebarAccountMenuContentProps = ComponentProps<typeof DropdownMenuContent>;

export function SidebarAccountMenuContent({ className, ...props }: SidebarAccountMenuContentProps) {
  const { isMobile } = useSidebar();
  return (
    <DropdownMenuContent
      data-part="sidebar-account-menu-content"
      side={isMobile ? "top" : "end"}
      align="end"
      className={(state) => {
        return cn("w-60", resolveClassName(className, state));
      }}
      {...props}
    />
  );
}
