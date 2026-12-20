import type { gaugeTrack } from "@/components/gelatin/styles/gauge-track";
import { createContext } from "react";

export type ProgressLook = Readonly<{
  slots: ReturnType<typeof gaugeTrack>;
  thickness: string;
  busy: boolean;
}>;

export const ProgressLookContext = createContext<ProgressLook | null>(null);
