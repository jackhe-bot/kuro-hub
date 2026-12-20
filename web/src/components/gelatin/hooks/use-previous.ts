"use client";

import { useState } from "react";

export function usePrevious<Value>(
  value: Value,
  same: (next: Value, previous: Value) => boolean = Object.is,
): Value | undefined {
  const [kept, setKept] = useState<{ current: Value; previous: Value | undefined }>({
    current: value,
    previous: undefined,
  });
  if (!same(value, kept.current)) {
    const next = { current: value, previous: kept.current };
    setKept(next);
    return next.previous;
  }
  return kept.previous;
}
