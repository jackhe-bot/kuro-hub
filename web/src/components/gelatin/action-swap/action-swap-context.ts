import type { PressView } from "@/components/gelatin/flows/press-flow";
import { createContext, use } from "react";

export type ActionSwapState = Readonly<{
  view: PressView;
  error: unknown;
  undo: boolean;
  toggle: boolean;
}>;

export const ActionSwapContext = createContext<ActionSwapState | null>(null);

export function useActionSwap(part: string): ActionSwapState {
  const state = use(ActionSwapContext);
  if (state === null) {
    throw new Error(`${part} must be inside an ActionSwap.`);
  }
  return state;
}

export type ActionSwapLabelDetails = Readonly<{ error: unknown; undo: boolean }>;
