"use client";

import { TooltipTrigger } from "@/components/gelatin/tooltip/tooltip-trigger";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { mergeProps, renderElement, type PartProps } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";

import { useOptionalSidebar } from "./sidebar-context";
import { sidebarRow } from "./sidebar-menu-button-variants";
import { useSidebarRowPress } from "./sidebar-row";

const sidebarMenuSubButton = tv({
  extend: sidebarRow,
  base: [
    "peer/menu-sub-button h-7 min-w-0 in-data-mobile:h-10 [&>svg]:text-sidebar-accent-foreground",
    "group-has-data-[slot=sidebar-menu-badge]/menu-sub-item:pe-[calc(var(--sidebar-menu-badge-width,20px)+12px)]",
  ],
  variants: { size: { sm: "h-6 text-xs", md: "text-sm" } },
  defaultVariants: { size: "md" },
});

type SidebarMenuSubButtonProps = PartProps<"a"> & {
  size?: "sm" | "md";
  isActive?: boolean;
  tooltip?: ReactNode;
};

export function SidebarMenuSubButton({
  size = "md",
  isActive = false,
  tooltip,
  className,
  render,
  ...props
}: SidebarMenuSubButtonProps) {
  const sidebar = useOptionalSidebar();
  const onRowPress = useSidebarRowPress();
  const appearance = useAppearance(undefined);
  const element = renderElement(
    "a",
    mergeProps(
      {
        "data-slot": "sidebar-menu-sub-button",
        "data-appearance": appearance,
        "data-size": size,
        "data-active": isActive ? "" : undefined,
        "aria-current": isActive ? "page" : undefined,
        onClick: onRowPress,
      } as const,
      props,
      {
        className: sidebarMenuSubButton({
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
