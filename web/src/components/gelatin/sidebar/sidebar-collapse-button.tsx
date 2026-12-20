"use client";

import { Kbd } from "@/components/gelatin/kbd/kbd";
import { useMessages } from "@/components/gelatin/controls/messages";
import { useShortcutHint } from "@/components/gelatin/controls/use-shortcut-hint";
import { SidebarSimpleIcon } from "@phosphor-icons/react/ssr";
import { mergeProps } from "@ui-sdk/react/primitive";
import type { ComponentProps, ReactNode } from "react";

import { useSidebarControls } from "./sidebar-context";
import { SidebarMenuButton } from "./sidebar-menu-button";
import { sidebarMessages } from "./sidebar-messages";

type SidebarCollapseButtonProps = Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "render" | "children"
> &
  Readonly<{ children?: ReactNode }>;

export function SidebarCollapseButton({ children, ...props }: SidebarCollapseButtonProps) {
  const messages = useMessages("sidebar", sidebarMessages);
  const { toggleSidebar, shortcut } = useSidebarControls();
  const hint = useShortcutHint(shortcut ?? "");
  return (
    <SidebarMenuButton
      {...mergeProps(
        {
          "data-part": "sidebar-collapse-button",
          "aria-keyshortcuts": shortcut === null ? undefined : hint.ariaKeyshortcuts,
          onClick: () => {
            toggleSidebar();
          },
          className: "sidebar-fold-open in-data-mobile:hidden",
        },
        props,
      )}
    >
      <SidebarSimpleIcon aria-hidden className="rtl:-scale-x-100" />
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {children ?? messages.collapse}
      </span>
      {shortcut === null ? null : <Kbd aria-hidden>{hint.label}</Kbd>}
    </SidebarMenuButton>
  );
}
