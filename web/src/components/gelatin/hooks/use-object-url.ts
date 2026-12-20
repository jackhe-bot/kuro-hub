"use client";

import { useEffect } from "react";

const urls = new WeakMap<Blob, { url: string; users: number }>();

function urlOf(blob: Blob) {
  const known = urls.get(blob);
  if (known !== undefined) {
    return known;
  }
  const entry = { url: URL.createObjectURL(blob), users: 0 };
  urls.set(blob, entry);
  return entry;
}

export function useObjectUrl(source: string | Blob | undefined): string | undefined {
  const blob = source instanceof Blob ? source : null;
  useEffect(() => {
    if (blob === null) {
      return undefined;
    }
    const entry = urlOf(blob);
    entry.users += 1;
    return () => {
      entry.users -= 1;
      setTimeout(() => {
        if (entry.users === 0 && urls.get(blob) === entry) {
          URL.revokeObjectURL(entry.url);
          urls.delete(blob);
        }
      }, 0);
    };
  }, [blob]);
  if (blob === null) {
    return typeof source === "string" ? source : undefined;
  }
  return urlOf(blob).url;
}
