"use client";

import { DropdownMenu } from "@/components/gelatin/dropdown-menu/dropdown-menu";
import { DropdownMenuLabel } from "@/components/gelatin/dropdown-menu/dropdown-menu-label";
import { DropdownMenuRadioGroup } from "@/components/gelatin/dropdown-menu/dropdown-menu-radio-group";
import { DropdownMenuRadioItem } from "@/components/gelatin/dropdown-menu/dropdown-menu-radio-item";
import { DropdownMenuTrigger } from "@/components/gelatin/dropdown-menu/dropdown-menu-trigger";
import type { ComponentProps, ReactNode } from "react";

import { SidebarIdentityButton } from "./sidebar-identity-button";
import type { SidebarSwitcherItem } from "./sidebar-switcher-item";
import { SidebarSwitcherMenuContent } from "./sidebar-switcher-menu-content";
import { SidebarSwitcherTile } from "./sidebar-switcher-tile";

type SidebarSwitcherProps<Item extends SidebarSwitcherItem> = Readonly<{
  items: readonly Item[];
  value: string;
  onValueChange: (id: string) => void;
  label: (open: Item) => string;
  caret?: ComponentProps<typeof SidebarIdentityButton>["caret"];
  size?: ComponentProps<typeof SidebarIdentityButton>["size"];
  detailDir?: ComponentProps<typeof SidebarIdentityButton>["detailDir"];
  heading?: string;
  menuClassName?: string;
  children?: ReactNode;
}>;

export function SidebarSwitcher<Item extends SidebarSwitcherItem>({
  items,
  value,
  onValueChange,
  label,
  caret,
  size,
  detailDir,
  menuClassName,
  heading,
  children,
}: SidebarSwitcherProps<Item>) {
  const open =
    items.find((item) => {
      return item.id === value;
    }) ?? items[0];
  if (open === undefined) {
    return null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <SidebarIdentityButton
            name={open.name}
            detail={open.detail}
            detailDir={detailDir}
            caret={caret}
            size={size}
            aria-label={label(open)}
          >
            <SidebarSwitcherTile item={open} />
          </SidebarIdentityButton>
        }
      />
      <SidebarSwitcherMenuContent className={menuClassName}>
        <DropdownMenuRadioGroup
          value={open.id}
          onValueChange={(next: string) => {
            onValueChange(next);
          }}
        >
          {heading === undefined ? null : <DropdownMenuLabel>{heading}</DropdownMenuLabel>}
          {items.map((item) => {
            return (
              <DropdownMenuRadioItem
                key={item.id}
                value={item.id}
                label={item.name}
                indicator="end-check"
                closeOnSelect
              >
                <SidebarSwitcherTile item={item} />
                <span className="grid min-w-0 flex-1">
                  <span className="truncate">{item.name}</span>
                  {item.detail === undefined ? null : (
                    <span className="truncate text-xs text-muted-foreground">{item.detail}</span>
                  )}
                </span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
        {children}
      </SidebarSwitcherMenuContent>
    </DropdownMenu>
  );
}
