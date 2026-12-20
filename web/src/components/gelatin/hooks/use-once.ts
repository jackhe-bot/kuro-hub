"use client";

import { useState } from "react";

export function useOnce<Value>(create: () => Value): Value {
  const [value] = useState(create);
  return value;
}
