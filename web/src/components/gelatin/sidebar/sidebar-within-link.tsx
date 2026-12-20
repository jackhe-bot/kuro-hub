"use client";

import { mergeProps } from "@ui-sdk/react/primitive";
import type { ComponentProps } from "react";

import { useSidebar } from "./sidebar-context";
import { useSidebarCurrent, useSidebarWithin } from "./sidebar-current-store";
import { SidebarMenuButton } from "./sidebar-menu-button";

type SidebarWithinLinkProps = Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "isActive" | "render"
> &
  Readonly<{ id: string; href: string; withinIds: readonly string[] }>;

export function SidebarWithinLink({ id, href, withinIds, ...props }: SidebarWithinLinkProps) {
  const [isCurrent, setCurrent] = useSidebarCurrent((current) => current === id);
  const childCurrent = useSidebarWithin(withinIds);
  const { isMobile, state } = useSidebar();
  const onRail = !isMobile && state === "collapsed";
  return (
    <SidebarMenuButton
      isActive={isCurrent || (onRail && childCurrent)}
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
