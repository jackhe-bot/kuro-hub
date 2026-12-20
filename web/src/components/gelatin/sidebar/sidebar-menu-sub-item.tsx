import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type SidebarMenuSubItemProps = PartProps<"li">;

export function SidebarMenuSubItem({
  className: classNameProp,
  render,
  ...props
}: SidebarMenuSubItemProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "li",
    {
      "data-slot": "sidebar-menu-sub-item",
      className: cn("group/menu-sub-item relative", className),
      ...props,
    },
    render,
  );
}
