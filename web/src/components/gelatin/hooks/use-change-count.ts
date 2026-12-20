"use client";

import { useState } from "react";

export function useChangeCount<Value>(
  value: Value,
  counts?: (next: Value, previous: Value) => boolean,
): number {
  const [previous, setPrevious] = useState(value);
  const [changes, setChanges] = useState(0);
  if (!Object.is(previous, value)) {
    setPrevious(value);
    if (counts === undefined || counts(value, previous)) {
      setChanges(changes + 1);
    }
  }
  return changes;
}
