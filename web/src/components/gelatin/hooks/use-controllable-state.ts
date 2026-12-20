"use client";

import { useState } from "react";

export function useControllableState<Value, Extra extends unknown[] = []>(
  value: Value | undefined,
  defaultValue: Value,
  onChange: ((next: Value, ...extra: Extra) => void) | undefined,
): readonly [Value, (next: Value, ...extra: Extra) => void] {
  const [own, setOwn] = useState(defaultValue);
  const current = value === undefined ? own : value;
  function set(next: Value, ...extra: Extra) {
    if (value === undefined) {
      setOwn(next);
    }
    if (!Object.is(next, current)) {
      onChange?.(next, ...extra);
    }
  }
  return [current, set] as const;
}
