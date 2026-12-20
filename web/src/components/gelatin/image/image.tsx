"use client";

import { useHydrated } from "@/components/gelatin/hooks/use-hydrated";
import { useObjectUrl } from "@/components/gelatin/hooks/use-object-url";
import { tv } from "@/components/gelatin/styles/tv";
import { Image as UnpicImage } from "@unpic/react";
import { Image as UnpicBaseImage } from "@unpic/react/base";
import { type ReactNode, type Ref, type SyntheticEvent, use } from "react";

import { ImageBox } from "./image-box";
import { ImageLoaderContext } from "./image-loader-context";
import {
  type ImageBoxAttributes,
  type ImagePlaceholder,
  type ImageStatus,
  boxAttributes,
  hasImageCdn,
  imageBoxStyle,
  keepSource,
  loaderSource,
  NO_BREAKPOINTS,
  placeholderBackground,
  preloadPriorityImage,
  type UnpicPassThroughProps,
} from "./image-model";
import { useImageLoad } from "./use-image-load";

const image = tv({
  slots: {
    img: [
      "text-transparent data-pending:opacity-0",
      "before:block before:size-full before:rounded-[inherit] before:bg-muted before:content-['']",
    ],
    fallback:
      "relative inline-block shrink-0 overflow-hidden text-muted-foreground [&_svg:not([class*='size-'])]:size-5",
  },
  variants: {
    placeholder: {
      muted: { fallback: "bg-muted" },
      skeleton: { fallback: "bg-muted" },
      blur: { fallback: "bg-muted" },
      color: { fallback: "bg-muted" },
      none: {},
    },
    waiting: { true: {}, false: {} },
    rounded: {
      none: {},
      default: { img: "rounded-lg", fallback: "rounded-lg" },
      full: { img: "rounded-full", fallback: "rounded-full" },
    },
  },
  compoundVariants: [
    { waiting: true, placeholder: "muted", className: { img: "bg-muted" } },
    { waiting: true, placeholder: "skeleton", className: { img: "shimmer-mask bg-accent" } },
  ],
  defaultVariants: { placeholder: "muted", waiting: false, rounded: "none" },
});

type ImageProps = UnpicPassThroughProps &
  ImageBoxAttributes & {
    src?: string | Blob;
    alt: string;
    placeholder?: ImagePlaceholder;
    blurDataURL?: string;
    placeholderColor?: string;
    fade?: boolean;
    rounded?: "none" | "default" | "full";
    onLoadingStatusChange?: (status: ImageStatus) => void;
    onLoad?: (event: SyntheticEvent<HTMLImageElement>) => void;
    onError?: (event: SyntheticEvent<HTMLImageElement>) => void;
    children?: ReactNode;
    ref?: Ref<HTMLImageElement>;
  };

export function Image({
  src: srcProp,
  alt,
  placeholder = "muted",
  blurDataURL,
  placeholderColor,
  fade = true,
  rounded,
  onLoadingStatusChange,
  onLoad,
  onError,
  children,
  className,
  background,
  ref,
  ...props
}: ImageProps) {
  const src = useObjectUrl(srcProp);
  const hydrated = useHydrated();
  const { status, waiting, imgRef, handleLoad, handleError } = useImageLoad({
    src,
    fade,
    ref,
    onLoadingStatusChange,
    onLoad,
    onError,
  });
  const slots = image({ placeholder, waiting, rounded });
  const loaded = loaderSource(use(ImageLoaderContext), src ?? "");
  if (props.priority === true && src !== undefined) {
    preloadPriorityImage(src, loaded, props.sizes);
  }

  if (status === "idle" || status === "error" || src === undefined) {
    return (
      <ImageBox
        status={status === "idle" ? "idle" : "error"}
        alt={alt}
        className={slots.fallback({ className })}
        style={imageBoxStyle(props)}
        attributes={boxAttributes(props)}
      >
        {children}
      </ImageBox>
    );
  }

  const backdrop = placeholderBackground(
    waiting,
    placeholder,
    background,
    blurDataURL,
    placeholderColor,
  );
  const own = {
    ref: imgRef,
    src,
    alt,
    "data-slot": "image",
    "data-status": status,
    "data-pending": waiting && hydrated ? "" : undefined,
    ...(backdrop === undefined ? {} : { background: backdrop }),
    className: slots.img({ className }),
    onLoad: handleLoad,
    onError: handleError,
  };
  const {
    operations: _operations,
    options: _options,
    cdn: _cdn,
    fallback: _fallback,
    ...imgProps
  } = props;
  if (loaded !== undefined) {
    return (
      <UnpicBaseImage
        {...imgProps}
        {...own}
        transformer={loaded.transformer}
        breakpoints={loaded.breakpoints}
      />
    );
  }
  return hasImageCdn({ src, cdn: props.cdn, fallback: props.fallback }) ? (
    <UnpicImage {...props} {...own} />
  ) : (
    <UnpicBaseImage {...imgProps} {...own} transformer={keepSource} breakpoints={NO_BREAKPOINTS} />
  );
}
