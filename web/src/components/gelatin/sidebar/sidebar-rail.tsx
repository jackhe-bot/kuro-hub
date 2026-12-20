"use client";

import { useMessages } from "@/components/gelatin/controls/messages";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { mergeProps, renderElement, type PartProps } from "@ui-sdk/react/primitive";

import { useSidebarControls } from "./sidebar-context";
import { sidebarMessages } from "./sidebar-messages";

type SidebarRailProps = PartProps<"button">;

export function SidebarRail({ className, render, ...props }: SidebarRailProps) {
  const messages = useMessages("sidebar", sidebarMessages);
  const { toggleSidebar, panelId } = useSidebarControls();
  return renderElement(
    "button",
    mergeProps(
      {
        type: "button",
        "data-slot": "sidebar-rail",
        "aria-label": messages.toggle,
        "aria-controls": panelId,
        tabIndex: -1,
        title: messages.toggle,
        onClick: () => {
          toggleSidebar();
        },
      } as const,
      props,
      {
        className: cn(
          "visible absolute inset-y-0 z-20 hidden w-4 cursor-ew-resize outline-none md:flex",
          "after:absolute after:inset-y-0 after:start-1/2 after:-ms-px after:w-0.5 after:transition-colors after:duration-(--duration-hover) after:ease-(--ease-hover) hover:after:bg-foreground/22",
          "in-data-[side=end]:-start-2 in-data-[side=start]:-end-2",
          "in-data-[side=end]:sidebar-offcanvas:-start-4 in-data-[side=start]:sidebar-offcanvas:-end-4",
          resolveClassName(className, {}),
        ),
      },
    ),
    render,
  );
}
