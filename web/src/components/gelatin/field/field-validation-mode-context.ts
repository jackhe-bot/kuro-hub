import type { FieldValidationMode } from "@/components/gelatin/controls/field-validation";
import { createContext } from "react";

export const FieldValidationModeContext = createContext<FieldValidationMode | undefined>(undefined);
