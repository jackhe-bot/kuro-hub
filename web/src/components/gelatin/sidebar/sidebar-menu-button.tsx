"use client";

import { TooltipTrigger } from "@/components/gelatin/tooltip/tooltip-trigger";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { mergeProps, renderElement, type PartProps } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";

import { useOptionalSidebar } from "./sidebar-context";
import {
  type SidebarMenuButtonVariantProps,
  sidebarMenuButtonVariants,
} from "./sidebar-menu-button-variants";
import { useSidebarRowPress } from "./sidebar-row";

type SidebarMenuButtonProps = PartProps<"button"> &
  SidebarMenuButtonVariantProps & {
    isActive?: boolean;
    tooltip?: ReactNode;
  };

export function SidebarMenuButton({
  isActive = false,
  variant,
  size = "default",
  tooltip,
  className,
  render,
  ...props
}: SidebarMenuButtonProps) {
  const sidebar = useOptionalSidebar();
  const onRowPress = useSidebarRowPress();
  const appearance = useAppearance(undefined);
  const element = renderElement(
    "button",
    mergeProps(
      {
        type: "button",
        "data-slot": "sidebar-menu-button",
        "data-appearance": appearance,
        "data-size": size,
        "data-active": isActive ? "" : undefined,
        "aria-current": isActive ? "page" : undefined,
        onClick: onRowPress,
      } as const,
      props,
      {
        className: sidebarMenuButtonVariants({
          variant,
          size,
          appearance,
          className: resolveClassName(className, {}),
        }),
      },
    ),
    render,
  );
  if (tooltip === undefined || sidebar === null) {
    return element;
  }
  return <TooltipTrigger controller={sidebar.rowTooltip} payload={tooltip} render={element} />;
}
