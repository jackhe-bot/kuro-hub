"use client";

import { type UseShortcutOptions, useShortcut } from "@ui-sdk/react/shortcuts";
import type { RefObject } from "react";

type SidebarShortcutOptions = UseShortcutOptions &
  Readonly<{
    controls: readonly RefObject<HTMLElement | null>[];
  }>;

export function useSidebarShortcut(
  keys: string | null | undefined,
  handler: () => void,
  { controls, when, ...options }: SidebarShortcutOptions,
) {
  useShortcut(keys, handler, {
    ...options,
    when: () => {
      const shown = controls.some((control) => {
        return control.current?.checkVisibility({ visibilityProperty: true }) === true;
      });
      return shown && (when === undefined || when());
    },
  });
}
