import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

export const sidebarRow = tv({
  base: [
    "flex w-full cursor-pointer items-center gap-2 overflow-hidden px-2 text-start outline-none select-none",
    "transition-[width,height,padding] duration-(--duration-panel) ease-(--ease-panel)",
    "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring active:bg-sidebar-accent aria-[haspopup]:data-open:bg-sidebar-accent",
    "disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50",
    "sidebar-row-content",
  ],
  variants: {
    appearance: {
      default:
        "rounded-md data-active:bg-background data-active:shadow-xs data-active:not-focus-visible:ring-1 data-active:not-focus-visible:ring-input dark:data-active:bg-input/30",
      native:
        "rounded-lg hover:bg-sidebar-accent/70 data-active:bg-sidebar-accent data-active:text-sidebar-accent-foreground data-active:hover:bg-sidebar-accent",
    },
  },
  defaultVariants: { appearance: "default" },
});

export const sidebarMenuButtonVariants = tv({
  extend: sidebarRow,
  base: [
    "peer/menu-button p-2 text-sm",
    "group-has-data-[slot=sidebar-menu-action]/menu-item:pe-8 group-has-data-[slot=sidebar-menu-badge]/menu-item:pe-[calc(var(--sidebar-menu-badge-width,20px)+12px)]",
    "sidebar-icon:size-8! sidebar-icon:p-2!",
  ],
  variants: {
    variant: {
      default: "",
      outline:
        "bg-background shadow-[0_0_0_1px_var(--sidebar-border)] hover:shadow-[0_0_0_1px_var(--sidebar-accent)]",
    },
    size: {
      default: "h-8 text-sm in-data-mobile:h-11",
      sm: "h-7 text-xs in-data-mobile:h-10",
      lg: "h-12 text-sm sidebar-icon:p-0!",
    },
  },
  compoundVariants: [
    {
      appearance: "native",
      variant: "outline",
      className: "bg-sidebar-accent/70 shadow-none hover:bg-sidebar-accent hover:shadow-none",
    },
  ],
  defaultVariants: { variant: "default", size: "default", appearance: "default" },
});

export type SidebarMenuButtonVariantProps = VariantProps<typeof sidebarMenuButtonVariants>;
