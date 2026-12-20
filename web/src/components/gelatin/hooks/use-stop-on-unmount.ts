"use client";

import { type RefObject, useEffect, useEffectEvent, useRef } from "react";

export function useStopOnUnmount(always?: () => void): RefObject<(() => void) | null> {
  const stop = useRef<(() => void) | null>(null);
  const end = useEffectEvent(() => {
    always?.();
  });
  useEffect(() => {
    return () => {
      stop.current?.();
      stop.current = null;
      end();
    };
  }, []);
  return stop;
}
