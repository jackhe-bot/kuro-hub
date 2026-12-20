"use client";

import { useEffect, useEffectEvent } from "react";

export function useTimeout<Key = undefined>(
  run: (key: Key) => void,
  ms: number | undefined,
  key?: Key,
) {
  const fire = useEffectEvent(run);
  useEffect(() => {
    if (ms === undefined) {
      return undefined;
    }
    const timer = setTimeout(() => {
      fire(key as Key);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [ms, key]);
}
