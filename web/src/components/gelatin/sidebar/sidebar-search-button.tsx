"use client";

import { Kbd } from "@/components/gelatin/kbd/kbd";
import { useMessages } from "@/components/gelatin/controls/messages";
import { useShortcutHint } from "@/components/gelatin/controls/use-shortcut-hint";
import { tv } from "@/components/gelatin/styles/tv";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/ssr";
import { mergeProps } from "@ui-sdk/react/primitive";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import type { ComponentProps, ReactNode } from "react";

import { SidebarMenuButton } from "./sidebar-menu-button";
import { sidebarMessages } from "./sidebar-messages";

const sidebarSearchButton = tv({
  slots: {
    label: "min-w-0 flex-1 truncate",
    kbd: "sidebar-fold-fade in-data-mobile:hidden",
  },
  variants: {
    variant: { default: {}, outline: { label: "text-muted-foreground" } },
  },
  defaultVariants: { variant: "default" },
});

type SidebarSearchButtonProps = Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "render" | "children"
> &
  Readonly<{
    children?: ReactNode;
    onSearch?: () => void;
    shortcut?: string | null;
  }>;

export function SidebarSearchButton({
  children,
  onSearch,
  shortcut = "mod+k",
  variant,
  tooltip,
  ...props
}: SidebarSearchButtonProps) {
  const messages = useMessages("sidebar", sidebarMessages);
  const label = children ?? messages.search;
  useShortcut(shortcut, () => onSearch?.(), { description: messages.search });
  const hint = useShortcutHint(shortcut ?? "");
  const slots = sidebarSearchButton({ variant });
  return (
    <SidebarMenuButton
      variant={variant}
      tooltip={tooltip ?? label}
      {...mergeProps(
        {
          "data-part": "sidebar-search-button",
          "aria-keyshortcuts": shortcut === null ? undefined : hint.ariaKeyshortcuts,
          onClick: () => {
            onSearch?.();
          },
        },
        props,
      )}
    >
      <MagnifyingGlassIcon aria-hidden />
      <span className={slots.label()}>{label}</span>
      {shortcut === null ? null : (
        <Kbd
          variant={variant === "outline" ? "default" : "ghost"}
          aria-hidden
          className={slots.kbd()}
        >
          {hint.label}
        </Kbd>
      )}
    </SidebarMenuButton>
  );
}
