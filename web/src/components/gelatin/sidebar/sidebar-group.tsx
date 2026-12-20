import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type SidebarGroupProps = PartProps<"div">;

export function SidebarGroup({ className: classNameProp, render, ...props }: SidebarGroupProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "sidebar-group",
      className: cn("relative flex w-full min-w-0 flex-col p-2", className),
      ...props,
    },
    render,
  );
}
