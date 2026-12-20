import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type SidebarMenuItemProps = PartProps<"li">;

export function SidebarMenuItem({
  className: classNameProp,
  render,
  ...props
}: SidebarMenuItemProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "li",
    {
      "data-slot": "sidebar-menu-item",
      className: cn("group/menu-item relative", className),
      ...props,
    },
    render,
  );
}
