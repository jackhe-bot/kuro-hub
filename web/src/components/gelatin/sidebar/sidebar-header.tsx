import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { sidebarPanelPart } from "./sidebar-panel-part";

const sidebarHeader = tv({
  extend: sidebarPanelPart,
  base: "flex flex-col gap-2 p-2 *:[--sidebar-fold-gap:--spacing(2)]",
});

type SidebarHeaderProps = PartProps<"div">;

export function SidebarHeader({ className: classNameProp, render, ...props }: SidebarHeaderProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    { "data-slot": "sidebar-header", className: sidebarHeader({ className }), ...props },
    render,
  );
}
