import { createContext } from "react";

export type ImageLoader = Readonly<{
  widths: readonly number[];
  url: (src: string, width: number) => string | undefined;
}>;

export const ImageLoaderContext = createContext<ImageLoader | undefined>(undefined);
