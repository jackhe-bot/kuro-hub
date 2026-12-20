"use client";

import { mergeProps } from "@ui-sdk/react/primitive";
import type { ComponentProps } from "react";

import { useSidebarCurrent } from "./sidebar-current-store";
import { SidebarMenuButton } from "./sidebar-menu-button";

type SidebarCurrentLinkProps = Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "isActive" | "render"
> &
  Readonly<{ id: string; href: string }>;

export function SidebarCurrentLink({ id, href, ...props }: SidebarCurrentLinkProps) {
  const [isCurrent, setCurrent] = useSidebarCurrent((current) => current === id);
  return (
    <SidebarMenuButton
      isActive={isCurrent}
      render={<a href={href} />}
      {...mergeProps(
        {
          onClick: () => {
            setCurrent(id);
          },
        },
        props,
      )}
    />
  );
}
