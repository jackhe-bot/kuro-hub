"use client";

import { Button } from "@/components/gelatin/button/button";
import { Kbd } from "@/components/gelatin/kbd/kbd";
import { useShortcutHint } from "@/components/gelatin/controls/use-shortcut-hint";
import { tv } from "@/components/gelatin/styles/tv";
import { type ReactNode, useRef } from "react";

import { SidebarMenuButton } from "./sidebar-menu-button";
import { useSidebarShortcut } from "./sidebar-shortcut";

const sidebarAction = tv({
  slots: {
    button: "sidebar-fold-open flex w-full",
    label: "min-w-0 flex-1 truncate text-start",
    kbd: "in-data-mobile:hidden",
    rail: "sidebar-fold-rail [--sidebar-fold-display:flex]",
  },
  variants: {
    look: { button: {}, row: { kbd: "sidebar-fold-fade" } },
    variant: { default: {}, outline: {}, secondary: {} },
  },
  compoundVariants: [{ look: "row", variant: "outline", class: { label: "font-medium" } }],
});

type SidebarActionProps = Readonly<{
  look?: "button" | "row";
  label: string;
  children: ReactNode;
  shortcut: string | null;
  onAction?: () => void;
  variant?: "default" | "outline" | "secondary";
  when?: () => boolean;
  part?: string;
}>;

export function SidebarAction({
  look = "button",
  label,
  children,
  shortcut,
  onAction,
  variant,
  when,
  part,
}: SidebarActionProps) {
  const button = useRef<HTMLButtonElement>(null);
  const twin = useRef<HTMLButtonElement>(null);
  useSidebarShortcut(shortcut, () => onAction?.(), {
    controls: [button, twin],
    description: label,
    when,
  });
  const hint = useShortcutHint(shortcut ?? "");
  const keys = shortcut === null ? undefined : hint.ariaKeyshortcuts;
  const slots = sidebarAction({ look, variant });
  if (look === "row") {
    return (
      <SidebarMenuButton
        ref={button}
        data-part={part}
        variant={variant === "outline" ? "outline" : "default"}
        tooltip={label}
        aria-keyshortcuts={keys}
        onClick={() => onAction?.()}
      >
        {children}
        <span className={slots.label()}>{label}</span>
        {shortcut === null ? null : (
          <Kbd aria-hidden className={slots.kbd()}>
            {hint.label}
          </Kbd>
        )}
      </SidebarMenuButton>
    );
  }
  return (
    <>
      <Button
        ref={button}
        data-part={part}
        variant={variant}
        aria-keyshortcuts={keys}
        className={slots.button()}
        onClick={() => onAction?.()}
      >
        {children}
        <span className={slots.label()}>{label}</span>
        {shortcut === null ? null : (
          <Kbd aria-hidden className={slots.kbd()}>
            {hint.label}
          </Kbd>
        )}
      </Button>
      <SidebarMenuButton
        ref={twin}
        data-part={part === undefined ? undefined : `${part}-rail`}
        tooltip={label}
        aria-keyshortcuts={keys}
        className={slots.rail()}
        onClick={() => onAction?.()}
      >
        {children}
        <span>{label}</span>
      </SidebarMenuButton>
    </>
  );
}
