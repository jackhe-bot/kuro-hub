import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { type ReactNode, use } from "react";

import { ControlsContext } from "./controls-context";

type ControlsProviderProps = Readonly<{
  appearance?: Appearance;
  size?: ControlSize;
  children: ReactNode;
}>;

export function ControlsProvider({ appearance, size, children }: ControlsProviderProps) {
  const parent = use(ControlsContext);
  return (
    <ControlsContext
      value={{
        appearance: appearance ?? parent.appearance,
        size: size ?? parent.size,
      }}
    >
      {children}
    </ControlsContext>
  );
}
