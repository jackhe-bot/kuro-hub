"use client";

import { useState } from "react";

export function useKeyChanged(key: string): boolean {
  const [firstKey] = useState(key);
  const [changed, setChanged] = useState(false);
  if (key !== firstKey && !changed) {
    setChanged(true);
  }
  return changed || key !== firstKey;
}
