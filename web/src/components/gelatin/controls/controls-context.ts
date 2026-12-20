import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { createContext } from "react";

export const ControlsContext = createContext<{
  appearance: Appearance;
  size: ControlSize | undefined;
}>({
  appearance: "default",
  size: undefined,
});
