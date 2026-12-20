import { Separator } from "@/components/gelatin/separator/separator";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import type { ComponentProps } from "react";

type SidebarSeparatorProps = ComponentProps<typeof Separator>;

export function SidebarSeparator({ className, ...props }: SidebarSeparatorProps) {
  return (
    <Separator
      data-part="sidebar-separator"
      className={(state) => {
        return cn("mx-2 w-auto bg-sidebar-border", resolveClassName(className, state));
      }}
      {...props}
    />
  );
}
