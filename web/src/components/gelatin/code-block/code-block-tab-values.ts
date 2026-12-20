import { createContext } from "react";

export const CodeBlockTabValuesContext = createContext<((value: string) => () => void) | null>(
  null,
);
