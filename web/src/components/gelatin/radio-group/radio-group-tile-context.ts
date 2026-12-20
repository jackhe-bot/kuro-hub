import type { TileSize } from "@/components/gelatin/styles/tile";
import { createContext } from "react";

export const RadioGroupTileSizeContext = createContext<TileSize>("default");
