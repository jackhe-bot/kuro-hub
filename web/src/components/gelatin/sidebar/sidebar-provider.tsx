"use client";

import { useMessages } from "@/components/gelatin/controls/messages";
import { setRefs } from "@/components/gelatin/hooks/set-refs";
import { useControllableState } from "@/components/gelatin/hooks/use-controllable-state";
import { useOnce } from "@/components/gelatin/hooks/use-once";
import { usePushOnChange } from "@/components/gelatin/hooks/use-push-on-change";
import { tv } from "@/components/gelatin/styles/tv";
import { Preferences } from "@ui-sdk/react/preferences";
import { useShortcut } from "@ui-sdk/react/shortcuts";
import { createTooltipController } from "@ui-sdk/react/tooltip";
import { type ComponentProps, useId, useRef } from "react";

import {
  createSidebarPreference,
  isMobileSidebar,
  SidebarContext,
  type SidebarPreference,
  type SidebarRowTooltipPayload,
} from "./sidebar-context";
import { sidebarMessages } from "./sidebar-messages";

const sidebarWrapper = tv({
  base: "group/sidebar-wrapper flex w-full [--sidebar-width-icon:3rem] [--sidebar-width:16rem] has-data-[variant=inset]:bg-sidebar",
  variants: {
    contained: { true: "relative overflow-clip", false: "min-h-svh" },
  },
});

type SidebarProviderProps = ComponentProps<"div"> & {
  preference?: SidebarPreference;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  openMobile?: boolean;
  defaultOpenMobile?: boolean;
  onOpenMobileChange?: (open: boolean) => void;
  shortcut?: string | null;
  contained?: boolean;
  nonce?: string;
};

export function SidebarProvider({
  preference: preferenceProp,
  defaultOpen = true,
  open: openProp,
  onOpenChange,
  openMobile: openMobileProp,
  defaultOpenMobile = false,
  onOpenMobileChange,
  shortcut = "mod+b",
  contained = false,
  nonce,
  className,
  children,
  ref,
  ...props
}: SidebarProviderProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const messages = useMessages("sidebar", sidebarMessages);
  const ownPreference = useOnce(() => {
    return createSidebarPreference({
      defaultState: (openProp ?? defaultOpen) ? "expanded" : "collapsed",
    });
  });
  const preference = preferenceProp ?? ownPreference;
  const [openMobile, setOpenMobile] = useControllableState(
    openMobileProp,
    defaultOpenMobile,
    onOpenMobileChange,
  );
  const rowTooltip = useOnce(() => {
    return createTooltipController<SidebarRowTooltipPayload>();
  });
  const panelId = useId();

  usePushOnChange(
    [openProp, preference],
    () => {
      if (openProp !== undefined) {
        preference.set(openProp ? "expanded" : "collapsed");
      }
    },
    { initial: "push" },
  );

  function setOpen(next: boolean) {
    if (openProp === undefined) {
      preference.set(next ? "expanded" : "collapsed");
    }
    onOpenChange?.(next);
  }
  function toggleSidebar() {
    if (isMobileSidebar(wrapperRef.current)) {
      setOpenMobile(!openMobile);
      return;
    }
    setOpen(preference.get().value !== "expanded");
  }
  const context = {
    preference,
    openMobile,
    setOpenMobile,
    setOpen,
    toggleSidebar,
    panelId,
    contained,
    shortcut,
    rowTooltip,
  };
  useShortcut(shortcut, toggleSidebar, {
    description: messages.toggle,
    when: () => {
      const active = wrapperRef.current?.ownerDocument.activeElement ?? null;
      return !(active instanceof HTMLElement && active.isContentEditable);
    },
  });
  return (
    <Preferences preferences={[preference]} nonce={nonce}>
      <SidebarContext value={context}>
        <div
          ref={(node) => setRefs(node, wrapperRef, ref)}
          data-slot="sidebar-wrapper"
          data-contained={contained ? "" : undefined}
          className={sidebarWrapper({ contained, className })}
          {...props}
        >
          {children}
        </div>
      </SidebarContext>
    </Preferences>
  );
}
