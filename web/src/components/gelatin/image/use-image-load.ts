"use client";

import { setRefs } from "@/components/gelatin/hooks/set-refs";
import { usePushOnChange } from "@/components/gelatin/hooks/use-push-on-change";
import { cssEase, ms, readMotionTokens } from "@/components/gelatin/styles/motion-tokens";
import { type Ref, type SyntheticEvent, useState } from "react";

import type { ImageStatus } from "./image-model";

type ImageLoadOptions = Readonly<{
  src: string | undefined;
  fade: boolean;
  ref: Ref<HTMLImageElement> | undefined;
  onLoadingStatusChange: ((status: ImageStatus) => void) | undefined;
  onLoad: ((event: SyntheticEvent<HTMLImageElement>) => void) | undefined;
  onError: ((event: SyntheticEvent<HTMLImageElement>) => void) | undefined;
}>;

export function useImageLoad({
  src,
  fade,
  ref,
  onLoadingStatusChange,
  onLoad,
  onError,
}: ImageLoadOptions) {
  const [result, setResult] = useState<Readonly<{ src: string; ok: boolean }> | null>(null);
  const [painted, setPainted] = useState(false);

  let status: ImageStatus = "loading";
  if (src === undefined) {
    status = "idle";
  } else if (result?.src === src) {
    status = result.ok ? "loaded" : "error";
  }

  const attach = (node: HTMLImageElement | null) => {
    if (node === null || src === undefined || !node.complete) {
      return;
    }
    if (node.naturalWidth === 0) {
      node.decode().then(
        () => {
          setResult({ src, ok: true });
          setPainted(true);
          return true;
        },
        () => {
          setResult({ src, ok: false });
          setPainted(false);
          return false;
        },
      );
      return;
    }
    node.removeAttribute("data-pending");
    setResult((previous) => {
      return previous?.src === src && previous.ok ? previous : { src, ok: true };
    });
    setPainted(true);
  };
  const imgRef = (node: HTMLImageElement | null) => {
    return setRefs(node, attach, ref);
  };

  usePushOnChange(
    [status],
    () => {
      onLoadingStatusChange?.(status);
    },
    { initial: "push" },
  );

  const handleLoad = (event: SyntheticEvent<HTMLImageElement>) => {
    const element = event.currentTarget;
    const loaded = src ?? "";
    onLoad?.(event);
    if (!fade || !element.hasAttribute("data-pending")) {
      setResult({ src: loaded, ok: true });
      setPainted(true);
      return;
    }
    element
      .decode()
      .catch((cause: unknown) => {
        reportError(cause);
      })
      .finally(() => {
        const tokens = readMotionTokens(element);
        element.animate(
          { opacity: [0, 1] },
          { duration: ms(tokens.fade), easing: cssEase(tokens.easeStandard) },
        );
        setResult({ src: loaded, ok: true });
        setPainted(true);
      });
  };

  const handleError = (event: SyntheticEvent<HTMLImageElement>) => {
    onError?.(event);
    setResult({ src: src ?? "", ok: false });
    setPainted(false);
  };

  const inline = src?.startsWith("data:") === true;
  return {
    status,
    waiting: status === "loading" && !painted && !inline,
    imgRef,
    handleLoad,
    handleError,
  };
}
