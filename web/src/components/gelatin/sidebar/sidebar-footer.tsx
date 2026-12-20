import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { sidebarPanelPart } from "./sidebar-panel-part";

const sidebarFooter = tv({
  extend: sidebarPanelPart,
  base: "flex flex-col gap-2 p-2 *:[--sidebar-fold-gap:--spacing(2)]",
});

type SidebarFooterProps = PartProps<"div">;

export function SidebarFooter({ className: classNameProp, render, ...props }: SidebarFooterProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    { "data-slot": "sidebar-footer", className: sidebarFooter({ className }), ...props },
    render,
  );
}
