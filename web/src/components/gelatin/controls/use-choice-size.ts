import { type ChoiceSize, toChoiceSize } from "@/components/gelatin/styles/control-size";
import { use } from "react";

import { ControlsContext } from "./controls-context";

export function useChoiceSize(size: ChoiceSize | undefined): ChoiceSize {
  const inherited = toChoiceSize(use(ControlsContext).size ?? "default");
  return size ?? inherited;
}
