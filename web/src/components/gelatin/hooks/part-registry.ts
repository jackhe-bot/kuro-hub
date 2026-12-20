"use client";

import { createAtom } from "@xstate/store";
import { type RefCallback, useLayoutEffect, useReducer, useRef, useSyncExternalStore } from "react";

import { microtaskBatch } from "./microtask-batch";

export type PartOrder = "document" | "mount";

export type PartRegistry<Entry> = Readonly<{
  register: (entry: Entry, element?: Element | null) => () => void;
  read: () => readonly Entry[];
  subscribe: (listener: () => void) => () => void;
  watch: (onChange: (entries: readonly Entry[]) => void) => () => void;
  changed: () => void;
}>;

export const NO_PARTS: readonly never[] = [];

type Registered<Entry> = Readonly<{ entry: Entry; element: Element | null }>;

function isPlainObject<Value>(value: Value): value is Value & object {
  return (
    typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype
  );
}

function sameEntry<Entry>(a: Entry, b: Entry) {
  if (Object.is(a, b)) {
    return true;
  }
  if (!isPlainObject(a) || !isPlainObject(b)) {
    return false;
  }
  const left = Object.entries(a);
  const right = new Map<string, unknown>(Object.entries(b));
  return (
    left.length === right.size &&
    left.every(([key, value]) => {
      return right.has(key) && Object.is(value, right.get(key));
    })
  );
}

function byPage<Entry>(a: Registered<Entry>, b: Registered<Entry>) {
  if (a.element === null || b.element === null || a.element === b.element) {
    return 0;
  }
  return a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

function sameList<Entry>(a: readonly Entry[], b: readonly Entry[]) {
  return (
    a.length === b.length &&
    a.every((entry, index) => {
      return sameEntry(entry, b[index]);
    })
  );
}

export function createPartRegistry<Entry>(
  options: Readonly<{ order?: PartOrder }> = {},
): PartRegistry<Entry> {
  const order = options.order ?? "document";
  const parts = new Map<symbol, Registered<Entry>>();
  const version = createAtom(0);
  const asked = createAtom(0);
  const list = createAtom<readonly Entry[]>(
    () => {
      version.get();
      const all = [...parts.values()];
      const next = (order === "document" ? all.toSorted(byPage) : all).map((part) => {
        return part.entry;
      });
      return next.length === 0 ? NO_PARTS : next;
    },
    { compare: sameList },
  );
  const heard = createAtom<Readonly<{ list: readonly Entry[]; asked: number }>>({
    list: NO_PARTS,
    asked: 0,
  });
  const put = (token: symbol, part: Registered<Entry> | null) => {
    if (part === null) {
      parts.delete(token);
    } else {
      parts.set(token, part);
    }
    version.set((count) => {
      return count + 1;
    });
    microtaskBatch.render(flush);
  };
  const flush = () => {
    const now = list.get();
    const before = heard.get();
    if (now === before.list && asked.get() === before.asked) {
      return;
    }
    heard.set({ list: now, asked: asked.get() });
  };
  const read = () => {
    return list.get();
  };
  const subscribe = (listener: () => void) => {
    const subscription = heard.subscribe(() => {
      listener();
    });
    return () => {
      subscription.unsubscribe();
    };
  };
  return {
    register: (entry, element = null) => {
      const token = Symbol("part");
      put(token, { entry, element });
      return () => {
        put(token, null);
      };
    },
    read,
    subscribe,
    watch: (onChange) => {
      onChange(read());
      return subscribe(() => {
        onChange(read());
      });
    },
    changed: () => {
      asked.set((count) => {
        return count + 1;
      });
      microtaskBatch.render(flush);
    },
  };
}

function bump(count: number) {
  return count + 1;
}

function readNoParts() {
  return NO_PARTS;
}

function hearNothing() {
  return () => {};
}

export function usePartEntries<Entry>(
  registry: PartRegistry<Entry> | null | undefined,
): readonly Entry[] {
  const entries: readonly Entry[] = useSyncExternalStore(
    registry?.subscribe ?? hearNothing,
    registry?.read ?? readNoParts,
    readNoParts,
  );
  const [, recheck] = useReducer(bump, 0);
  useLayoutEffect(() => {
    if (registry != null && registry.read() !== entries) {
      recheck();
    }
  });
  return entries;
}

export function usePartRegistration<Entry>(
  registry: PartRegistry<Entry> | null | undefined,
  entry: Entry,
): RefCallback<Element> {
  const element = useRef<Element | null>(null);
  useLayoutEffect(() => {
    return registry?.register(entry, element.current);
  });
  return (node: Element | null) => {
    element.current = node;
  };
}

export function useRegisteredElement<Part extends Element>(
  registry: PartRegistry<Part> | null | undefined,
): RefCallback<Part> {
  const element = useRef<Part | null>(null);
  useLayoutEffect(() => {
    const part = element.current;
    if (part === null || registry == null) {
      return undefined;
    }
    return registry.register(part, part);
  });
  return (node: Part | null) => {
    element.current = node;
  };
}
