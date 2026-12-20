import { useHydrated } from "@/components/gelatin/hooks/use-hydrated";
import { createLocalStorage } from "@ui-sdk/core";
import { createStore } from "@xstate/store";
import { useSelector } from "@xstate/store-react";

function createTabStore(key: string) {
  const storage = createLocalStorage(`gelatin-code-block:${key}`);
  const store = createStore({
    context: { tab: storage.get() },
    on: {
      chose: (_context, event: { tab: string }, enq) => {
        enq.effect(() => {
          storage.set(event.tab);
        });
        return { tab: event.tab };
      },
      heard: (context, event: { tab: string | null }) => {
        return event.tab === context.tab ? undefined : { tab: event.tab };
      },
    },
  });
  storage.subscribe((tab) => {
    store.trigger.heard({ tab });
  });
  return store;
}

function noTab(): string | null {
  return null;
}

const NO_TAB = createStore({ context: { tab: noTab() }, on: {} });

const stores = new Map<string, ReturnType<typeof createTabStore>>();

function storeOf(key: string) {
  let store = stores.get(key);
  if (store === undefined) {
    store = createTabStore(key);
    stores.set(key, store);
  }
  return store;
}

export function useSyncedTab(key: string | undefined) {
  const hydrated = useHydrated();
  const value = useSelector(hydrated && key !== undefined ? storeOf(key) : NO_TAB, (snapshot) => {
    return snapshot.context.tab;
  });
  function set(next: string) {
    if (key !== undefined) {
      storeOf(key).trigger.chose({ tab: next });
    }
  }
  return [value, set] as const;
}
