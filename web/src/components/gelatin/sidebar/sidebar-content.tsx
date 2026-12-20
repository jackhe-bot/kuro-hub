import { ScrollArea } from "@/components/gelatin/scroll-area/scroll-area";
import { cn } from "@/components/gelatin/styles/cn";
import type { ComponentProps, ReactNode } from "react";

import { sidebarPanelPart } from "./sidebar-panel-part";

type SidebarContentProps = Omit<
  ComponentProps<typeof ScrollArea>,
  "className" | "children" | "fade" | "focusRing" | "scrollbars" | "showScrollToEnd"
> &
  Readonly<{
    className?: string;
    children?: ReactNode;
  }>;

export function SidebarContent({ className, children, ...props }: SidebarContentProps) {
  return (
    <ScrollArea
      aria-label="Sidebar navigation"
      data-part="sidebar-content"
      fade="vertical"
      focusRing="inset"
      className={sidebarPanelPart({
        className: [
          "min-h-0 flex-1 *:data-[slot=scroll-area-viewport]:overscroll-contain *:data-[slot=scroll-area-viewport]:pointer-fine:overscroll-none",
          "[&>[data-slot=scroll-area-viewport]>[data-slot=scroll-area-content]]:flex [&>[data-slot=scroll-area-viewport]>[data-slot=scroll-area-content]]:min-h-full [&>[data-slot=scroll-area-viewport]>[data-slot=scroll-area-content]]:flex-col",
          "sidebar-icon:*:data-[slot=scroll-area-scrollbar]:hidden",
        ],
      })}
      {...props}
    >
      <div
        data-slot="sidebar-content"
        className={cn("flex flex-1 flex-col gap-2 *:[--sidebar-fold-gap:--spacing(2)]", className)}
      >
        {children}
      </div>
    </ScrollArea>
  );
}
