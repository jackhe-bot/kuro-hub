"use client";

import { createAtom } from "@xstate/store";
import { useState, useSyncExternalStore } from "react";

import { afterPaint } from "./after-paint";

type SnapshotSource<Snapshot> = Readonly<{
  getSnapshot: () => Snapshot;
  subscribe: (listener: () => void) => Readonly<{ unsubscribe: () => void }>;
}>;

type PaintedStore<Shown> = Readonly<{
  read: () => Shown;
  subscribe: (listener: () => void) => () => void;
}>;

function createPaintedStore<Snapshot, Shown>(
  actor: SnapshotSource<Snapshot>,
  select: (snapshot: Snapshot) => Shown,
): PaintedStore<Shown> {
  const painted = createAtom<Readonly<{ value: Shown }>>(
    { value: select(actor.getSnapshot()) },
    {
      compare: (before, after) => {
        return Object.is(before.value, after.value);
      },
    },
  );
  const readers = createAtom(0);
  const live = createAtom(() => {
    return readers.get() > 0;
  });
  const hear = () => {
    painted.set({ value: select(actor.getSnapshot()) });
    let cancel: (() => void) | null = null;
    const subscription = actor.subscribe(() => {
      cancel ??= afterPaint(() => {
        cancel = null;
        painted.set({ value: select(actor.getSnapshot()) });
      });
    });
    return () => {
      subscription.unsubscribe();
      cancel?.();
    };
  };
  let stopHearing: (() => void) | null = null;
  live.subscribe((on) => {
    stopHearing?.();
    stopHearing = on ? hear() : null;
  });
  return {
    read: () => {
      return painted.get().value;
    },
    subscribe: (listener) => {
      readers.set((count) => {
        return count + 1;
      });
      const heard = painted.subscribe(() => {
        listener();
      });
      return () => {
        heard.unsubscribe();
        readers.set((count) => {
          return count - 1;
        });
      };
    },
  };
}

export function usePaintedSnapshot<Snapshot>(actor: SnapshotSource<Snapshot>): Snapshot;
export function usePaintedSnapshot<Snapshot, Shown>(
  actor: SnapshotSource<Snapshot>,
  select: (snapshot: Snapshot) => Shown,
): Shown;
export function usePaintedSnapshot<Snapshot, Shown>(
  actor: SnapshotSource<Snapshot>,
  select?: (snapshot: Snapshot) => Shown,
): Snapshot | Shown {
  const [store] = useState(() => {
    return createPaintedStore<Snapshot, Snapshot | Shown>(
      actor,
      select ??
        ((snapshot) => {
          return snapshot;
        }),
    );
  });
  return useSyncExternalStore(store.subscribe, store.read, store.read);
}
