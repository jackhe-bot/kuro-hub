import type { ReactNode } from "react";

import { type ImageLoader, ImageLoaderContext } from "./image-loader-context";

type ImageLoaderProviderProps = Readonly<{
  loader: ImageLoader;
  children: ReactNode;
}>;

export function ImageLoaderProvider({ loader, children }: ImageLoaderProviderProps) {
  return <ImageLoaderContext value={loader}>{children}</ImageLoaderContext>;
}
