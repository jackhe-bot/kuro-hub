"use client";

import { TextMorph, type TextMorphProps } from "@/components/gelatin/text-engine/text-morph";
import type { PressView } from "@/components/gelatin/flows/press-flow";
import { useAnnounce } from "@/components/gelatin/hooks/use-announce";

import { type ActionSwapLabelDetails, useActionSwap } from "./action-swap-context";
import { ACTION_SWAP_LOOK } from "./action-swap-look";

type ActionSwapLabelProps = Omit<TextMorphProps, "children" | "look"> & {
  children: (view: PressView, details: ActionSwapLabelDetails) => string;
  announce?: (view: PressView, details: ActionSwapLabelDetails) => string | undefined;
};

export function ActionSwapLabel({ children, announce, ...props }: ActionSwapLabelProps) {
  const { view, error, undo, toggle } = useActionSwap("ActionSwapLabel");
  const details = { error, undo };
  const text = children(view, details);
  const ended = !toggle && (view === "done" || view === "error");
  useAnnounce(ended ? (announce?.(view, details) ?? text) : undefined, {
    priority: view === "error" ? "assertive" : "polite",
  });
  return (
    <TextMorph data-part="action-swap-label" withinControl {...props} look={ACTION_SWAP_LOOK}>
      {text}
    </TextMorph>
  );
}
