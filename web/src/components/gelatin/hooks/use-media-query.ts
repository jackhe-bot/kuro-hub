"use client";

import { useSyncExternalStore } from "react";

export const PHONE_QUERY = "(max-width: 39.99rem)";

export function useMediaQuery(query: string, serverValue = false) {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener("change", onChange);
      return () => {
        list.removeEventListener("change", onChange);
      };
    },
    () => {
      return window.matchMedia(query).matches;
    },
    () => {
      return serverValue;
    },
  );
}
