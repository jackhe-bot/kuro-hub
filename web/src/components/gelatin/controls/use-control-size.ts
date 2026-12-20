import type { ControlSize } from "@/components/gelatin/styles/control-size";

import { useProvidedSize } from "./use-provided-size";

export function useControlSize(size: ControlSize | undefined): ControlSize {
  const provided = useProvidedSize();
  return size ?? provided ?? "default";
}
