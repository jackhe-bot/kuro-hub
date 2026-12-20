"use client";

import type { MouseEvent } from "react";

import { isMobileSidebar, useOptionalSidebar } from "./sidebar-context";

export function isRowLabelCutOff(target: EventTarget | null | undefined) {
  const row =
    target instanceof Element
      ? target.closest("[data-slot=sidebar-menu-button],[data-slot=sidebar-menu-sub-button]")
      : null;
  const label = row?.querySelector(":scope > span:last-child");
  return label instanceof HTMLElement && label.scrollWidth > label.clientWidth;
}

export function useSidebarRowPress() {
  const sidebar = useOptionalSidebar();
  return (event: MouseEvent<HTMLElement>) => {
    if (sidebar === null || event.defaultPrevented) {
      return;
    }
    const row = event.currentTarget;
    if (row.hasAttribute("aria-haspopup")) {
      return;
    }
    const mobile = isMobileSidebar(row);
    const expanded = row.getAttribute("aria-expanded");
    if (expanded === null) {
      if (mobile) {
        sidebar.setOpenMobile(false);
      }
      return;
    }
    const rail = row.closest("[data-slot=sidebar][data-collapsible=icon]");
    if (!mobile && rail !== null && sidebar.preference.get().value === "collapsed") {
      if (expanded === "true") {
        event.preventDefault();
      }
      sidebar.setOpen(true);
    }
  };
}
