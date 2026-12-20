"use client";

import { mergeProps } from "@ui-sdk/react/primitive";
import type { ComponentProps } from "react";

import { useSidebarCurrent } from "./sidebar-current-store";
import { SidebarMenuSubButton } from "./sidebar-menu-sub-button";

type SidebarSubLinkProps = Omit<ComponentProps<typeof SidebarMenuSubButton>, "isActive"> &
  Readonly<{
    id: string;
  }>;

export function SidebarSubLink({ id, ...props }: SidebarSubLinkProps) {
  const [isCurrent, setCurrent] = useSidebarCurrent((current) => current === id);
  return (
    <SidebarMenuSubButton
      isActive={isCurrent}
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
