import { useHydrated } from "@/components/gelatin/hooks/use-hydrated";
import { ariaKeyshortcuts, formatShortcut } from "@ui-sdk/core";
import type { ReactNode } from "react";

export type ShortcutHint = Readonly<{ label: ReactNode; ariaKeyshortcuts: string; apple: boolean }>;

function keysAsIs(keys: string) {
  return keys;
}

export function useShortcutHint(
  keys: string,
  { text = keysAsIs }: Readonly<{ text?: (keys: string) => string }> = {},
): ShortcutHint {
  const hydrated = useHydrated();
  if (!hydrated) {
    const appleKeys = ariaKeyshortcuts(keys, true);
    const otherKeys = ariaKeyshortcuts(keys, false);
    return {
      label: (
        <>
          <span className="platform-apple:hidden">{text(formatShortcut(keys, false))}</span>
          <span className="hidden platform-apple:inline">{text(formatShortcut(keys, true))}</span>
        </>
      ),
      ariaKeyshortcuts: appleKeys === otherKeys ? appleKeys : `${appleKeys} ${otherKeys}`,
      apple: false,
    };
  }
  const apple = formatShortcut("mod").includes("⌘");
  return {
    label: text(formatShortcut(keys, apple)),
    ariaKeyshortcuts: ariaKeyshortcuts(keys, apple),
    apple,
  };
}
