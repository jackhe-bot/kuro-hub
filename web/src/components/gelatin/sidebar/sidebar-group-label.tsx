import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

type SidebarGroupLabelProps = PartProps<"div">;

export function SidebarGroupLabel({
  className,
  render,
  children,
  ...props
}: SidebarGroupLabelProps) {
  return renderElement(
    "div",
    {
      ...props,
      children: typeof children === "string" ? <span>{children}</span> : children,
      "data-slot": "sidebar-group-label",
      className: cn(
        "flex h-8 min-w-0 shrink-0 items-center rounded-md px-2 text-xs font-medium text-sidebar-foreground/70 outline-none",
        "has-[~[data-slot=sidebar-group-action]]:pe-8 [&>span]:min-w-0 [&>span]:truncate",
        "transition-[margin,opacity,visibility] duration-(--duration-panel) ease-(--ease-panel) focus-visible:ring-2 focus-visible:ring-sidebar-ring [&>svg]:size-4 [&>svg]:shrink-0",
        "aria-expanded:w-full aria-expanded:cursor-pointer aria-expanded:hover:bg-sidebar-accent aria-expanded:hover:text-sidebar-accent-foreground",
        "sidebar-icon:invisible sidebar-icon:-mt-8 sidebar-icon:opacity-0",
        resolveClassName(className, {}),
      ),
    },
    render,
  );
}
