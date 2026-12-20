"use client";

import { useEffectEvent, useLayoutEffect, useRef } from "react";

type PushOptions = Readonly<{
  initial?: "skip" | "push";
}>;

export function usePushOnChange(
  values: readonly unknown[],
  push: () => void,
  { initial = "skip" }: PushOptions = {},
) {
  const last = useRef<readonly unknown[] | null>(initial === "skip" ? values : null);
  const run = useEffectEvent(push);
  useLayoutEffect(() => {
    const previous = last.current;
    if (
      previous !== null &&
      previous.length === values.length &&
      previous.every((value, index) => {
        return Object.is(value, values[index]);
      })
    ) {
      return;
    }
    last.current = values;
    run();
  });
}
