import type { Appearance } from "@/components/gelatin/styles/appearance";
import { use } from "react";

import { ControlsContext } from "./controls-context";

export function useAppearance(appearance: Appearance | undefined): Appearance {
  const inherited = use(ControlsContext).appearance;
  return appearance ?? inherited;
}
