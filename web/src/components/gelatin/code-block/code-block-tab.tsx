"use client";

import { TabsTrigger } from "@/components/gelatin/tabs/tabs-trigger";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { mergeProps } from "@ui-sdk/react/primitive";
import { type ComponentProps, use } from "react";

import { CodeBlockTabValuesContext } from "./code-block-tab-values";

type CodeBlockTabProps = ComponentProps<typeof TabsTrigger>;

export function CodeBlockTab({ value, className, ...props }: CodeBlockTabProps) {
  const add = use(CodeBlockTabValuesContext);
  const key = value ?? undefined;
  const own = {
    ref: (element: HTMLElement | null) => {
      return element === null || key === undefined || add === null ? undefined : add(key);
    },
  };
  return (
    <TabsTrigger
      value={value}
      className={(state) => {
        return cn("h-10 flex-none font-mono text-xs", resolveClassName(className, state));
      }}
      {...mergeProps(own, props)}
    />
  );
}
