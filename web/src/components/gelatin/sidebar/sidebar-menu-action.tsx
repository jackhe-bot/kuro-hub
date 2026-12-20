import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

const sidebarMenuAction = tv({
  base: [
    "absolute end-1.5 top-1.5 flex aspect-square w-5 cursor-pointer items-center justify-center rounded-md p-0 text-sidebar-foreground transition-opacity duration-(--duration-fade) ease-(--ease-fade) outline-none",
    "peer-hover/menu-button:text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring [&>svg]:size-4 [&>svg]:shrink-0",
    "sidebar-fold-fade hit-area",
    "peer-data-[size=lg]/menu-button:top-3.5 peer-data-[size=sm]/menu-button:top-1 in-data-mobile:top-3 in-data-mobile:peer-data-[size=lg]/menu-button:top-3.5 in-data-mobile:peer-data-[size=sm]/menu-button:top-2.5",
  ],
  variants: {
    showOnHover: {
      true:
        "peer-data-active/menu-button:text-sidebar-accent-foreground aria-expanded:opacity-100 data-open:opacity-100 pointer-fine:opacity-0 pointer-fine:group-focus-within/menu-item:opacity-100 pointer-fine:group-hover/menu-item:opacity-100",
    },
  },
});

type SidebarMenuActionProps = PartProps<"button"> & { showOnHover?: boolean };

export function SidebarMenuAction({
  showOnHover = false,
  className,
  render,
  ...props
}: SidebarMenuActionProps) {
  return renderElement(
    "button",
    {
      type: "button",
      ...props,
      "data-slot": "sidebar-menu-action",
      className: sidebarMenuAction({
        showOnHover,
        className: resolveClassName(className, {}),
      }),
    },
    render,
  );
}
