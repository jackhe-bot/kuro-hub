"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { CaretDownIcon, CaretUpDownIcon } from "@phosphor-icons/react/ssr";
import { mergeProps } from "@ui-sdk/react/primitive";
import type { ComponentProps, ReactNode } from "react";

import { SidebarMenuButton } from "./sidebar-menu-button";

const sidebarIdentityButton = tv({
  slots: {
    root: "gap-2.5",
    text: "grid min-w-0 flex-1 text-start",
    name: "truncate",
    detail: "truncate text-xs leading-4 text-muted-foreground",
    caret: "ms-auto shrink-0 text-muted-foreground",
  },
  variants: {
    size: {
      default: {},
      sm: { root: "h-10 px-2" },
    },
    lone: {
      false: { name: "leading-5 font-medium" },
      true: { name: "text-body font-semibold" },
    },
    ltrDetail: { true: { detail: "rtl:text-end" }, false: {} },
    caret: {
      "up-down": { caret: "size-4" },
      down: { caret: "size-3.5!" },
    },
    rail: { true: { root: "sidebar-fold-rail [--sidebar-fold-display:flex]" }, false: {} },
  },
  defaultVariants: { size: "default", lone: false, ltrDetail: false, rail: false },
});

type SidebarIdentityButtonProps = Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "size"
> &
  Readonly<{
    children: ReactNode;
    name: ReactNode;
    detail?: ReactNode;
    detailDir?: "ltr";
    caret?: "up-down" | "down";
    size?: "default" | "sm";
    rail?: boolean;
  }>;

export function SidebarIdentityButton({
  children,
  name,
  detail,
  detailDir,
  caret,
  size = "default",
  rail = false,
  tooltip,
  className,
  ...props
}: SidebarIdentityButtonProps) {
  const slots = sidebarIdentityButton({
    size,
    lone: detail === undefined,
    ltrDetail: detailDir === "ltr",
    caret,
    rail,
  });
  const Caret = caret === "down" ? CaretDownIcon : CaretUpDownIcon;
  return (
    <SidebarMenuButton
      size="lg"
      tooltip={tooltip ?? (typeof name === "string" ? name : undefined)}
      className={slots.root({ className: resolveClassName(className, {}) })}
      {...mergeProps({ "data-part": "sidebar-identity-button" }, props)}
    >
      {children}
      <span className={slots.text()}>
        <span className={slots.name()}>{name}</span>
        {detail === undefined ? null : (
          <span dir={detailDir} className={slots.detail()}>
            {detail}
          </span>
        )}
      </span>
      {caret === undefined ? null : (
        <Caret aria-hidden className={slots.caret({ className: "sidebar-fold-fade" })} />
      )}
    </SidebarMenuButton>
  );
}
