"use client";

import { type AnyStore, createStore } from "@xstate/store";
import { useSelector } from "@xstate/store-react";
import { createContext, use } from "react";

export function createSidebarCurrentStore<Value>(initial: Value, startControlled: boolean) {
  return createStore<
    { current: Value; controlled: boolean },
    { chose: { value: Value }; synced: { value: Value | undefined } },
    { changed: { value: Value } }
  >({
    context: { current: initial, controlled: startControlled },
    on: {
      chose: (context, event: { value: Value }, enq) => {
        if (Object.is(event.value, context.current)) {
          return undefined;
        }
        enq.emit.changed({ value: event.value });
        return context.controlled ? undefined : { ...context, current: event.value };
      },
      synced: (context, event: { value: Value | undefined }) => {
        const controlled = event.value !== undefined;
        const current = event.value === undefined ? context.current : event.value;
        if (controlled === context.controlled && Object.is(current, context.current)) {
          return undefined;
        }
        return { current, controlled };
      },
    },
  });
}

export type SidebarCurrentStore<Value> = ReturnType<typeof createSidebarCurrentStore<Value>>;

export const SidebarCurrentContext = createContext<AnyStore | null>(null);

export function useSidebarCurrent<Selected, Value = string>(select: (current: Value) => Selected) {
  const store = use(SidebarCurrentContext);
  if (store === null) {
    throw new Error("useSidebarCurrent needs a SidebarCurrent around the sidebar.");
  }
  const typed = store as SidebarCurrentStore<Value>;
  const selected = useSelector(typed, (snapshot) => {
    return select(snapshot.context.current);
  });
  const set = (value: Value) => {
    typed.trigger.chose({ value });
  };
  const update = (next: (was: Value) => Value) => {
    typed.trigger.chose({ value: next(typed.get().context.current) });
  };
  return [selected, set, update] as const;
}

export function useSidebarWithin(ids: readonly string[]) {
  const [within] = useSidebarCurrent((current: string) => ids.includes(current));
  return within;
}
