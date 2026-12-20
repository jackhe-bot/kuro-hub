import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { use } from "react";

import { ControlsContext } from "./controls-context";

export function useProvidedSize(): ControlSize | undefined {
  return use(ControlsContext).size;
}
