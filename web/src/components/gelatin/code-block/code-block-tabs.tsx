"use client";

import { Tabs } from "@/components/gelatin/tabs/tabs";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type ComponentProps, useState } from "react";

import { useSyncedTab } from "./code-block-tab-store";
import { CodeBlockTabValuesContext } from "./code-block-tab-values";

type CodeBlockTabsProps = Omit<ComponentProps<typeof Tabs>, "value" | "onValueChange"> & {
  value?: string;
  onValueChange?: (value: string) => void;
  syncKey?: string;
};

export function CodeBlockTabs({
  syncKey,
  value,
  defaultValue,
  onValueChange,
  className,
  ...props
}: CodeBlockTabsProps) {
  const [synced, setSynced] = useSyncedTab(syncKey);
  const [values, setValues] = useState<ReadonlyArray<string>>([]);
  const add = (tab: string) => {
    setValues((current) => {
      return [...current, tab];
    });
    return () => {
      setValues((current) => {
        return current.filter((entry) => {
          return entry !== tab;
        });
      });
    };
  };
  const shared = synced !== null && values.includes(synced) ? synced : undefined;
  const controlled = value ?? shared;
  return (
    <CodeBlockTabValuesContext value={add}>
      <Tabs
        data-part="code-block-tabs"
        className={(state) => {
          return cn("gap-0", resolveClassName(className, state));
        }}
        defaultValue={defaultValue}
        value={controlled}
        onValueChange={(next) => {
          const text = String(next);
          setSynced(text);
          onValueChange?.(text);
        }}
        {...props}
      />
    </CodeBlockTabValuesContext>
  );
}
