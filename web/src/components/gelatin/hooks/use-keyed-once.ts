"use client";

import { useState } from "react";

export function useKeyedOnce<Key, Value>(key: Key, create: (key: Key) => Value): Value {
  const [kept, setKept] = useState(() => {
    return { key, value: create(key) };
  });
  if (!Object.is(kept.key, key)) {
    const next = { key, value: create(key) };
    setKept(next);
    return next.value;
  }
  return kept.value;
}
