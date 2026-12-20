"use client";

import { Button } from "@/components/gelatin/button/button";
import { ICON_BUTTON_SIZES } from "@/components/gelatin/button/button-variants";
import { Tooltip } from "@/components/gelatin/tooltip/tooltip";
import { TooltipContent } from "@/components/gelatin/tooltip/tooltip-content";
import { TooltipShortcut } from "@/components/gelatin/tooltip/tooltip-shortcut";
import { TooltipTrigger } from "@/components/gelatin/tooltip/tooltip-trigger";
import { useMessages } from "@/components/gelatin/controls/messages";
import { useProvidedSize } from "@/components/gelatin/controls/use-provided-size";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SidebarSimpleIcon } from "@phosphor-icons/react/ssr";
import { mergeProps } from "@ui-sdk/react/primitive";
import type { ComponentProps } from "react";

import { useSidebar } from "./sidebar-context";
import { sidebarMessages } from "./sidebar-messages";

type SidebarTriggerProps = ComponentProps<typeof Button>;

export function SidebarTrigger({ className, children, size, ...props }: SidebarTriggerProps) {
  const provided = useProvidedSize();
  const iconSize = size ?? (provided === undefined ? undefined : ICON_BUTTON_SIZES[provided]);
  const messages = useMessages("sidebar", sidebarMessages);
  const { toggleSidebar, open, openMobile, isMobile, panelId, shortcut } = useSidebar();
  return (
    <Tooltip {...(shortcut === null ? {} : { shortcut })}>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size={iconSize ?? "icon-sm"}
            {...mergeProps(
              {
                "data-sidebar": "trigger",
                "aria-label": messages.toggle,
                "aria-expanded": isMobile ? openMobile : open,
                "aria-controls": isMobile ? (openMobile ? `${panelId}-sheet` : undefined) : panelId,
                onClick: () => {
                  toggleSidebar();
                },
              },
              props,
            )}
            className={(state) => {
              return cn(
                iconSize === undefined && "size-7 in-data-[slot=sidebar-header-bar]:size-8",
                resolveClassName(className, state),
              );
            }}
          >
            {children ?? <SidebarSimpleIcon aria-hidden className="rtl:-scale-x-100" />}
          </Button>
        }
      />
      <TooltipContent side="bottom">
        {messages.toggle}
        <TooltipShortcut />
      </TooltipContent>
    </Tooltip>
  );
}
