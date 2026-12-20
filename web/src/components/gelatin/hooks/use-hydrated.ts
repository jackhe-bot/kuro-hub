"use client";

import { useSyncExternalStore } from "react";

function subscribe() {
  return () => {};
}

export function useHydrated() {
  return useSyncExternalStore(
    subscribe,
    () => {
      return true;
    },
    () => {
      return false;
    },
  );
}
