"use client";

import { DropdownMenuRadioGroup } from "@/components/gelatin/dropdown-menu/dropdown-menu-radio-group";
import { DropdownMenuRadioItem } from "@/components/gelatin/dropdown-menu/dropdown-menu-radio-item";
import { DropdownMenuSub } from "@/components/gelatin/dropdown-menu/dropdown-menu-sub";
import { DropdownMenuSubContent } from "@/components/gelatin/dropdown-menu/dropdown-menu-sub-content";
import { DropdownMenuSubTrigger } from "@/components/gelatin/dropdown-menu/dropdown-menu-sub-trigger";
import { useMessages } from "@/components/gelatin/controls/messages";
import { useControllableState } from "@/components/gelatin/hooks/use-controllable-state";
import { tv } from "@/components/gelatin/styles/tv";
import { CircleHalfIcon, MonitorIcon, MoonIcon, SunIcon } from "@phosphor-icons/react/ssr";
import type { ComponentProps } from "react";

import { sidebarMessages } from "./sidebar-messages";
import type { SidebarTheme } from "./sidebar-theme";

const sidebarThemeMenu = tv({
  slots: {
    label: "min-w-0 flex-1 truncate",
    picked: "text-xs leading-4 text-muted-foreground",
    content: "w-40",
  },
});

type SidebarThemeMenuProps = Omit<ComponentProps<typeof DropdownMenuSub>, "children"> &
  Readonly<{
    value?: SidebarTheme;
    defaultValue?: SidebarTheme;
    onValueChange?: (value: SidebarTheme) => void;
  }>;

export function SidebarThemeMenu({
  value: valueProp,
  defaultValue = "system",
  onValueChange,
  ...props
}: SidebarThemeMenuProps) {
  const messages = useMessages("sidebar", sidebarMessages);
  const [value, setValue] = useControllableState(valueProp, defaultValue, onValueChange);
  const slots = sidebarThemeMenu();
  const options = [
    { value: "light", label: messages.themeLight, icon: SunIcon },
    { value: "dark", label: messages.themeDark, icon: MoonIcon },
    { value: "system", label: messages.themeSystem, icon: MonitorIcon },
  ] as const;
  const picked = options.find((option) => {
    return option.value === value;
  });
  return (
    <DropdownMenuSub {...props}>
      <DropdownMenuSubTrigger data-part="sidebar-theme-menu">
        <CircleHalfIcon aria-hidden />
        <span className={slots.label()}>{messages.appearance}</span>
        {picked === undefined ? null : <span className={slots.picked()}>{picked.label}</span>}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className={slots.content()}>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next: string) => {
            const option = options.find((item) => {
              return item.value === next;
            });
            if (option !== undefined) {
              setValue(option.value);
            }
          }}
        >
          {options.map((option) => {
            return (
              <DropdownMenuRadioItem key={option.value} value={option.value} indicator="end-check">
                <option.icon aria-hidden />
                {option.label}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
