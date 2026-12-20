"use client";

import { Tooltip } from "@/components/gelatin/tooltip/tooltip";
import { TooltipContent } from "@/components/gelatin/tooltip/tooltip-content";
import { mergeProps } from "@ui-sdk/react/primitive";
import type { ComponentProps } from "react";

import { rowTooltipLabel, isMobileSidebar, useSidebarControls } from "./sidebar-context";
import { isRowLabelCutOff } from "./sidebar-row";

type SidebarRowTooltipProps = Omit<
  ComponentProps<typeof Tooltip>,
  "controller" | "type" | "children"
> &
  Readonly<{
    collapsible: "offcanvas" | "icon" | "none";
  }>;

export function SidebarRowTooltip({ collapsible, ...props }: SidebarRowTooltipProps) {
  const { rowTooltip, preference } = useSidebarControls();
  const shows = (target: EventTarget | null | undefined) => {
    if (
      isMobileSidebar(target instanceof Element ? target : null) ||
      (target instanceof Element && target.closest("[data-slot=sidebar][data-moving]") !== null)
    ) {
      return false;
    }
    if (collapsible === "icon" && preference.get().value === "collapsed") {
      return true;
    }
    return isRowLabelCutOff(target);
  };
  const own: Pick<ComponentProps<typeof Tooltip>, "onOpenChange" | "onPayloadChange"> = {
    onOpenChange: (open, details) => {
      if (open && !shows(details.event?.target)) {
        details.cancel();
      }
    },
    onPayloadChange: (_payload, details) => {
      if (!shows(details.event?.target)) {
        details.cancel();
        rowTooltip.close();
      }
    },
  };
  return (
    <Tooltip delay={0} {...mergeProps(own, props)} controller={rowTooltip} type="description">
      <TooltipContent side="end">
        {(tip) => {
          return rowTooltipLabel(tip.payload);
        }}
      </TooltipContent>
    </Tooltip>
  );
}
