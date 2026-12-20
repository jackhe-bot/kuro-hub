import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type SidebarMenuProps = PartProps<"ul">;

export function SidebarMenu({ className: classNameProp, render, ...props }: SidebarMenuProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "ul",
    {
      "data-slot": "sidebar-menu",
      className: cn(
        "flex w-full min-w-0 flex-col gap-0.5 *:[--sidebar-fold-gap:--spacing(0.5)]",
        className,
      ),
      ...props,
    },
    render,
  );
}
