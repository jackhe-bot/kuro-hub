import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

type SidebarGroupActionProps = PartProps<"button">;

export function SidebarGroupAction({ className, render, ...props }: SidebarGroupActionProps) {
  return renderElement(
    "button",
    {
      type: "button",
      ...props,
      "data-slot": "sidebar-group-action",
      className: cn(
        "absolute end-3.5 top-3.5 flex aspect-square w-5 cursor-pointer items-center justify-center rounded-md p-0 text-sidebar-foreground transition-opacity duration-(--duration-fade) ease-(--ease-fade) outline-none",
        "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring [&>svg]:size-4 [&>svg]:shrink-0",
        "sidebar-fold-fade hit-area",
        resolveClassName(className, {}),
      ),
    },
    render,
  );
}
