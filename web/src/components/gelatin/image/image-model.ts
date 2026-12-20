import { transformProps } from "@unpic/core";
import type { ImageProps as UnpicImageProps } from "@unpic/react";
import type { CSSProperties } from "react";
import { preload } from "react-dom";

import type { ImageLoader } from "./image-loader-context";

export type ImageStatus = "idle" | "loading" | "loaded" | "error";

export type ImagePlaceholder = "muted" | "skeleton" | "blur" | "color" | "none";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export type UnpicPassThroughProps = DistributiveOmit<
  UnpicImageProps,
  "src" | "placeholder" | "children" | "onLoad" | "onError"
>;

const px = (value: number | string | undefined) => {
  return typeof value === "number" ? `${value}px` : value;
};

export function imageBoxStyle({
  layout,
  width,
  height,
  aspectRatio,
  unstyled,
}: Readonly<{
  unstyled?: boolean;
  layout?: string;
  width?: number | string;
  height?: number | string;
  aspectRatio?: number;
}>): CSSProperties {
  if (unstyled === true) {
    return {};
  }
  const w = typeof width === "string" ? Number.parseFloat(width) : width;
  const h = typeof height === "string" ? Number.parseFloat(height) : height;
  const ratio = aspectRatio ?? (w !== undefined && h !== undefined && h > 0 ? w / h : undefined);
  if (layout === "fixed") {
    return { width: px(width), height: px(height) };
  }
  if (layout === "fullWidth") {
    return { width: "100%", aspectRatio: ratio, height: px(height) };
  }
  return { width: "100%", maxWidth: px(width), maxHeight: px(height), aspectRatio: ratio };
}

export function placeholderBackground(
  waiting: boolean,
  placeholder: ImagePlaceholder,
  background: string | undefined,
  blurDataURL: string | undefined,
  placeholderColor: string | undefined,
) {
  if (!waiting) {
    return background;
  }
  if (placeholder === "blur" && blurDataURL !== undefined) {
    return blurDataURL;
  }
  if (placeholder === "color" && placeholderColor !== undefined) {
    return placeholderColor;
  }
  return background;
}

export function hasImageCdn({
  src,
  cdn,
  fallback,
}: Readonly<{
  src: string;
  cdn: UnpicImageProps["cdn"] | undefined;
  fallback: UnpicImageProps["fallback"] | undefined;
}>) {
  if (src.startsWith("data:") || src.startsWith("blob:")) {
    return false;
  }
  const probe: object = transformProps({
    src,
    ...(cdn === undefined ? {} : { cdn }),
    ...(fallback === undefined ? {} : { fallback }),
    layout: "fixed",
    width: 1,
    height: 1,
    unstyled: true,
  });
  return !("layout" in probe);
}

export function loaderSource(loader: ImageLoader | undefined, src: string) {
  if (
    loader === undefined ||
    src.startsWith("data:") ||
    src.startsWith("blob:") ||
    loader.url(src, 1) === undefined
  ) {
    return undefined;
  }
  return {
    transformer: (file: string | URL, operations: Readonly<{ width?: number | string }>) => {
      const path = file.toString();
      return loader.url(path, Number(operations.width)) ?? path;
    },
    breakpoints: [...loader.widths],
  };
}

export function preloadPriorityImage(
  src: string,
  loaded: ReturnType<typeof loaderSource>,
  sizes: string | undefined,
) {
  if (src.startsWith("data:") || src.startsWith("blob:")) {
    return;
  }
  const steps = loaded?.breakpoints.map((width) => {
    return `${loaded.transformer(src, { width })} ${String(width)}w`;
  });
  preload(src, {
    as: "image",
    fetchPriority: "high",
    imageSrcSet: steps?.join(", "),
    imageSizes: steps === undefined ? undefined : (sizes ?? "100vw"),
  });
}

export function keepSource(src: string | URL) {
  return src.toString();
}

export const NO_BREAKPOINTS: number[] = [];

export type ImageBoxAttributes = Readonly<{
  id?: string;
  title?: string;
  "data-icon"?: "inline-start" | "inline-end";
  "data-part"?: string;
}>;

export function boxAttributes({
  id,
  title,
  "data-icon": dataIcon,
  "data-part": dataPart,
}: ImageBoxAttributes): ImageBoxAttributes {
  return { id, title, "data-icon": dataIcon, "data-part": dataPart };
}
