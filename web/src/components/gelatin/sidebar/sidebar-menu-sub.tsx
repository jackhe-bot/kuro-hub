import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type SidebarMenuSubProps = PartProps<"ul">;

export function SidebarMenuSub({
  className: classNameProp,
  render,
  ...props
}: SidebarMenuSubProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "ul",
    {
      "data-slot": "sidebar-menu-sub",
      className: cn(
        "ms-3.5 me-px flex min-w-0 translate-x-px flex-col gap-0.5 border-s border-sidebar-border py-0.5 ps-2.5 rtl:-translate-x-px",
        "sidebar-fold-open",
        className,
      ),
      ...props,
    },
    render,
  );
}
