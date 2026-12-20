"use client";

import { useTimeout } from "@/components/gelatin/hooks/use-timeout";
import { type ComponentProps, useState } from "react";

import { ProgressLabel } from "./progress-label";
import { ProgressValue } from "./progress-value";
import { Progress } from "./progress";

type ProgressDemoProps = Omit<ComponentProps<typeof Progress>, "value" | "children"> &
  Readonly<{ label: string }>;

export function ProgressDemo({ label, ...props }: ProgressDemoProps) {
  const [value, setValue] = useState(12);
  useTimeout(
    (current) => {
      setValue(current >= 100 ? 12 : Math.min(100, current + 17));
    },
    900,
    value,
  );
  return (
    <Progress className="w-80" {...props} value={value}>
      <ProgressLabel>{label}</ProgressLabel>
      <ProgressValue />
    </Progress>
  );
}
