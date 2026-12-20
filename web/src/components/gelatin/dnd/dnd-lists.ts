import { arrayMove } from "./dnd-geometry";

export type DndContainer = Readonly<{ id: string; items: readonly string[] }>;

export function asRecord(value: readonly DndContainer[]) {
  const record: Record<string, readonly string[]> = {};
  for (const container of value) {
    record[container.id] = container.items;
  }
  return record;
}

export function containerOf(value: readonly DndContainer[], id: string) {
  return value.find((container) => {
    return container.items.includes(id);
  });
}

export function isList(value: readonly DndContainer[], id: string) {
  return value.some((container) => {
    return container.id === id;
  });
}

export function sameLists(a: readonly DndContainer[], b: readonly DndContainer[]) {
  return (
    a.length === b.length &&
    a.every((container, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        other.id === container.id &&
        other.items.length === container.items.length &&
        container.items.every((item, at) => {
          return other.items[at] === item;
        })
      );
    })
  );
}

export function moveItem(value: readonly DndContainer[], id: string, to: string, index: number) {
  return value.map((list) => {
    const items = list.items.filter((item) => {
      return item !== id;
    });
    if (list.id === to) {
      items.splice(Math.max(0, Math.min(items.length, index)), 0, id);
    }
    return { id: list.id, items };
  });
}

export function moveList(value: readonly DndContainer[], id: string, index: number) {
  const from = value.findIndex((list) => {
    return list.id === id;
  });
  return from === -1 ? [...value] : arrayMove(value, from, index);
}

export function placeOf(value: readonly DndContainer[], id: string) {
  const list = containerOf(value, id);
  return list === undefined ? undefined : { list: list.id, index: list.items.indexOf(id) };
}

export function reconcileDraft(
  draft: readonly DndContainer[],
  next: readonly DndContainer[],
  active: string,
) {
  const drafts = new Map(
    draft.map((list) => {
      return [list.id, list.items] as const;
    }),
  );
  return next.map((list) => {
    const committed = new Set(list.items);
    const items = (drafts.get(list.id) ?? []).filter((id) => {
      return id === active || committed.has(id);
    });
    const kept = new Set(items);
    for (const [index, id] of list.items.entries()) {
      if (id !== active && !kept.has(id)) {
        items.splice(Math.min(index, items.length), 0, id);
        kept.add(id);
      }
    }
    return { id: list.id, items };
  });
}

export function reconcileOrder(
  draft: readonly DndContainer[],
  next: readonly DndContainer[],
  active: string,
) {
  const order =
    reconcileDraft(
      [{ id: "", items: draft.map((list) => list.id) }],
      [{ id: "", items: next.map((list) => list.id) }],
      active,
    )[0]?.items ?? [];
  return order.flatMap((id) => {
    const list = next.find((other) => {
      return other.id === id;
    });
    return list === undefined ? [] : [list];
  });
}

export function inListOrder(value: readonly DndContainer[], group: readonly string[]) {
  const wanted = new Set(group);
  return value.flatMap((list) => {
    return list.items.filter((id) => wanted.has(id));
  });
}

export function withoutGroup(
  value: readonly DndContainer[],
  group: readonly string[],
  active: string,
) {
  const riders = new Set(group.filter((id) => id !== active));
  return value.map((list) => {
    return { id: list.id, items: list.items.filter((id) => !riders.has(id)) };
  });
}

export function withGroup(
  value: readonly DndContainer[],
  group: readonly string[],
  active: string,
) {
  const riders = new Set(group);
  return value.map((list) => {
    return {
      id: list.id,
      items: list.items.flatMap((id) => {
        return id === active ? [...group] : riders.has(id) ? [] : [id];
      }),
    };
  });
}
