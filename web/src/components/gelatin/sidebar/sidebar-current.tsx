"use client";

import { useActorEmitted } from "@/components/gelatin/hooks/use-actor-emitted";
import { useOnce } from "@/components/gelatin/hooks/use-once";
import { usePushOnChange } from "@/components/gelatin/hooks/use-push-on-change";
import type { ReactNode } from "react";

import { createSidebarCurrentStore, SidebarCurrentContext } from "./sidebar-current-store";

type SidebarCurrentProps<Value> = Readonly<{
  value?: Value;
  defaultValue: Value;
  onValueChange?: (value: Value) => void;
  children?: ReactNode;
}>;

export function SidebarCurrent<Value>({
  value,
  defaultValue,
  onValueChange,
  children,
}: SidebarCurrentProps<Value>) {
  const store = useOnce(() => {
    return createSidebarCurrentStore<Value>(value ?? defaultValue, value !== undefined);
  });
  usePushOnChange([value], () => {
    store.trigger.synced({ value });
  });
  useActorEmitted(store, "changed", (event) => {
    onValueChange?.(event.value);
  });
  return <SidebarCurrentContext value={store}>{children}</SidebarCurrentContext>;
}
