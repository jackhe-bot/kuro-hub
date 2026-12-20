"use client";

import { useMediaQuery } from "@/components/gelatin/hooks/use-media-query";
import { createPreference } from "@ui-sdk/core";
import { usePreference } from "@ui-sdk/react/preferences";
import type { createTooltipController } from "@ui-sdk/react/tooltip";
import { createContext, isValidElement, type ReactNode, use } from "react";

export type SidebarState = "expanded" | "collapsed";

type PreferenceOptions = Parameters<typeof createPreference<SidebarState>>[0];

export const SIDEBAR_MOBILE_QUERY = "(max-width: 47.99rem)";

export function isMobileSidebar(element: Element | null | undefined) {
  return element?.ownerDocument.defaultView?.matchMedia(SIDEBAR_MOBILE_QUERY).matches ?? false;
}

export function createSidebarPreference(
  options: Readonly<{
    defaultState?: SidebarState;
    storage?: PreferenceOptions["storage"];
  }> = {},
) {
  return createPreference<SidebarState>({
    values: ["expanded", "collapsed"],
    defaultValue: options.defaultState ?? "expanded",
    attribute: "data-sidebar-state",
    storage: options.storage,
  });
}

export type SidebarPreference = ReturnType<typeof createSidebarPreference>;

export type SidebarRowTooltip = ReturnType<
  typeof createTooltipController<SidebarRowTooltipPayload>
>;

export type SidebarRowTooltipPayload = ReactNode;

export function rowTooltipLabel(payload: unknown): ReactNode {
  if (typeof payload === "string" || typeof payload === "number" || isValidElement(payload)) {
    return payload;
  }
  return null;
}

type SidebarContextValue = Readonly<{
  preference: SidebarPreference;
  openMobile: boolean;
  setOpenMobile: (open: boolean) => void;
  setOpen: (open: boolean) => void;
  toggleSidebar: () => void;
  panelId: string;
  contained: boolean;
  shortcut: string | null;
  rowTooltip: SidebarRowTooltip;
}>;

export const SidebarContext = createContext<SidebarContextValue | null>(null);

export function useSidebarControls() {
  const context = use(SidebarContext);
  if (context === null) {
    throw new Error("Sidebar parts need a SidebarProvider around them.");
  }
  return context;
}

export function useSidebar() {
  const context = useSidebarControls();
  const { value } = usePreference(context.preference);
  const isMobile = useMediaQuery(SIDEBAR_MOBILE_QUERY);
  return { ...context, state: value, open: value === "expanded", isMobile };
}

export function useOptionalSidebar() {
  return use(SidebarContext);
}
