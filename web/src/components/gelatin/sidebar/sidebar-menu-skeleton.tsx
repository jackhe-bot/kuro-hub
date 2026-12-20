"use client";

import { Skeleton } from "@/components/gelatin/skeleton/skeleton";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";
import { useId } from "react";

const sidebarMenuSkeleton = tv({
  slots: {
    row: "flex h-8 items-center gap-2 rounded-md px-2 sidebar-icon:size-8 sidebar-icon:justify-center sidebar-icon:px-0",
    text: "sidebar-fold-fade h-4 flex-1",
    icon: "size-4 rounded-md",
  },
  variants: {
    showIcon: { true: {}, false: { icon: "sidebar-fold-rail" } },
  },
});

type SidebarMenuSkeletonProps = PartProps<"div"> & { showIcon?: boolean };

export function SidebarMenuSkeleton({
  showIcon = false,
  className: classNameProp,
  render,
  ...props
}: SidebarMenuSkeletonProps) {
  const className = resolveClassName(classNameProp, {});
  const id = useId();
  const width = 50 + (Number.parseInt(id.replaceAll(/\D/gu, "") || "0", 10) % 41);
  const slots = sidebarMenuSkeleton({ showIcon });
  return renderElement(
    "div",
    {
      "data-slot": "sidebar-menu-skeleton",
      className: slots.row({ className }),
      ...props,
      children: (
        <>
          <Skeleton className={slots.icon()} />
          <Skeleton className={slots.text()} style={{ maxWidth: `${width}%` }} />
        </>
      ),
    },
    render,
  );
}
