"use client";

import { observeSize } from "@/components/gelatin/styles/observe-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { mergeProps, type PartProps, renderElement } from "@ui-sdk/react/primitive";
import type { VariantProps } from "tailwind-variants/config";

const sidebarMenuBadge = tv({
  base: [
    "pointer-events-none absolute end-1 top-1.5 flex h-5 min-w-5 items-center justify-end rounded-md px-1 text-xs font-medium text-sidebar-foreground tabular-nums select-none",
    "peer-hover/menu-button:text-sidebar-accent-foreground peer-data-active/menu-button:text-sidebar-accent-foreground peer-data-[size=lg]/menu-button:top-3.5 peer-data-[size=sm]/menu-button:top-1 in-data-mobile:top-3 in-data-mobile:peer-data-[size=lg]/menu-button:top-3.5 in-data-mobile:peer-data-[size=sm]/menu-button:top-2.5",
    "peer-hover/menu-sub-button:text-sidebar-accent-foreground peer-data-active/menu-sub-button:text-sidebar-accent-foreground peer-data-[size=sm]/menu-sub-button:top-0.5 peer-data-[slot=sidebar-menu-sub-button]/menu-sub-button:top-1 in-data-mobile:peer-data-[slot=sidebar-menu-sub-button]/menu-sub-button:top-2.5",
    "has-[>[data-slot=dot]:only-child]:end-1.5 has-[>[data-slot=dot]:only-child]:w-5 has-[>[data-slot=dot]:only-child]:justify-center has-[>[data-slot=dot]:only-child]:px-0",
    "transition-colors duration-(--duration-panel) ease-(--ease-panel) *:opacity-[var(--sidebar-menu-badge-content-opacity,1)] *:transition-opacity *:duration-(--duration-panel) *:ease-(--ease-panel)",
    "before:absolute before:-end-px before:top-px before:size-2 before:rounded-full before:bg-info before:opacity-0 before:ring-2 before:ring-sidebar before:transition-opacity before:duration-(--duration-panel) before:ease-(--ease-panel)",
    "sidebar-icon:text-transparent sidebar-icon:[--sidebar-menu-badge-content-opacity:0] sidebar-icon:peer-hover/menu-button:text-transparent sidebar-icon:peer-data-active/menu-button:text-transparent",
  ],
  variants: {
    variant: {
      default: "sidebar-icon:before:opacity-100 sidebar-icon:before:delay-(--duration-panel)",
      total: "font-normal text-muted-foreground before:hidden",
    },
  },
  defaultVariants: { variant: "default" },
});

const BADGE_WIDTH = "--sidebar-menu-badge-width";

function measureBadge(badge: HTMLDivElement | null) {
  const row = badge?.parentElement;
  if (badge === null || row === null || row === undefined) {
    return () => {};
  }
  const stop = observeSize(
    badge,
    ([entry]) => {
      const width = entry?.borderBoxSize[0]?.inlineSize ?? badge.offsetWidth;
      row.style.setProperty(BADGE_WIDTH, `${width}px`);
    },
    { box: "border-box" },
  );
  return () => {
    stop();
    row.style.removeProperty(BADGE_WIDTH);
  };
}

type SidebarMenuBadgeProps = PartProps<"div"> & VariantProps<typeof sidebarMenuBadge>;

export function SidebarMenuBadge({
  variant,
  className: classNameProp,
  render,
  ...props
}: SidebarMenuBadgeProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    mergeProps({ ref: measureBadge }, props, {
      "data-slot": "sidebar-menu-badge",
      className: sidebarMenuBadge({ variant, className }),
    }),
    render,
  );
}
