import { createController } from "@ui-sdk/core";
import { createAtom } from "@xstate/store";

import type { DndPoint } from "./dnd-geometry";

export type DndDriver<Item = string> = Readonly<{
  pickUp: (at: DndPoint, item: Item) => boolean;
  carry: (at: DndPoint) => void;
  drop: () => void;
  putBack: () => void;
}>;

export function createDndDriverController<Item = string>(): DndDriver<Item> {
  return createController<DndDriver<Item>>();
}

type DriverHost = Readonly<{
  element: (slot: "root") => Element | null | undefined;
  onDestroy: (cleanup: () => void) => void;
}>;

export function driverMethods<Item>(
  host: DriverHost,
  make: (doc: Document) => Readonly<{ driver: DndDriver<Item>; destroy: () => void }>,
): DndDriver<Item> {
  const made = createAtom<ReturnType<typeof make> | null>(null);
  const current = () => {
    const existing = made.get();
    if (existing !== null) {
      return existing.driver;
    }
    const fresh = make(host.element("root")?.ownerDocument ?? document);
    made.set(fresh);
    return fresh.driver;
  };
  host.onDestroy(() => {
    made.get()?.destroy();
    made.set(null);
  });
  return {
    pickUp: (at, item) => {
      return current().pickUp(at, item);
    },
    carry: (at) => {
      current().carry(at);
    },
    drop: () => {
      current().drop();
    },
    putBack: () => {
      current().putBack();
    },
  };
}
