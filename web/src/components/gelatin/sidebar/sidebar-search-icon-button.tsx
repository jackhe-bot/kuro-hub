"use client";

import { Button } from "@/components/gelatin/button/button";
import { useMessages } from "@/components/gelatin/controls/messages";
import { useShortcutHint } from "@/components/gelatin/controls/use-shortcut-hint";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/ssr";
import { mergeProps } from "@ui-sdk/react/primitive";
import { type ComponentProps, useRef } from "react";

import { sidebarMessages } from "./sidebar-messages";
import { useSidebarShortcut } from "./sidebar-shortcut";

type SidebarSearchIconButtonProps = Omit<
  ComponentProps<typeof Button>,
  "children" | "variant" | "size"
> &
  Readonly<{
    onSearch?: () => void;
    shortcut?: string | null;
  }>;

export function SidebarSearchIconButton({
  onSearch,
  shortcut = "mod+k",
  ...props
}: SidebarSearchIconButtonProps) {
  const messages = useMessages("sidebar", sidebarMessages);
  const button = useRef<HTMLButtonElement>(null);
  useSidebarShortcut(shortcut, () => onSearch?.(), {
    controls: [button],
    description: messages.search,
  });
  const hint = useShortcutHint(shortcut ?? "");
  return (
    <Button
      ref={button}
      variant="ghost"
      size="icon-sm"
      {...mergeProps(
        {
          "data-part": "sidebar-search-icon-button",
          "aria-label": messages.search,
          "aria-keyshortcuts": shortcut === null ? undefined : hint.ariaKeyshortcuts,
          onClick: () => {
            onSearch?.();
          },
        },
        props,
      )}
    >
      <MagnifyingGlassIcon aria-hidden />
    </Button>
  );
}
