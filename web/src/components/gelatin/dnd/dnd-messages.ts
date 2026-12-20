export const dndMessages = {
  roleDescription: "sortable",
  instructions:
    "To pick up an item, press Space or Enter. While dragging, use the arrow keys to move it. Press Space or Enter again to drop it in its new place, or press Escape to cancel.",
  picked: (name: string, position: string, total: string, list: string) => {
    return `Picked up ${name}. ${name} is in position ${position} of ${total} in ${list}.`;
  },
  moved: (name: string, position: string, total: string, list: string) => {
    return `${name} was moved into position ${position} of ${total} in ${list}.`;
  },
  dropped: (name: string, position: string, total: string, list: string) => {
    return `${name} was dropped at position ${position} of ${total} in ${list}.`;
  },
  canceled: (name: string) => {
    return `Dragging was canceled. ${name} was put back.`;
  },
  handle: (name: string) => {
    return `Drag ${name}`;
  },
  board: "the board",
  overZone: (name: string, zone: string) => {
    return `${name} is over ${zone}.`;
  },
  refusedZone: (name: string, zone: string) => {
    return `${zone} does not take ${name}.`;
  },
  droppedZone: (name: string, zone: string) => {
    return `${name} was dropped on ${zone}.`;
  },
  group: (name: string, count: string) => {
    return `${count} items, ${name} first`;
  },
  combine: (name: string, target: string) => {
    return `Drop to combine ${name} with ${target}.`;
  },
  combined: (name: string, target: string) => {
    return `${name} was combined with ${target}.`;
  },
  depth: (name: string, level: string) => {
    return `${name} is at level ${level}.`;
  },
  redone: (name: string) => {
    return `The move of ${name} was done again.`;
  },
  filesDropped: (count: string, place: string) => {
    return `${count} files added to ${place}.`;
  },
  undone: (name: string) => {
    return `The move of ${name} was undone.`;
  },
  full: (list: string, limit: string) => {
    return `${list} is full (${limit} of ${limit}).`;
  },
  pinned: (name: string) => {
    return `${name} is pinned and keeps its place.`;
  },
  droppedFree: (name: string) => {
    return `${name} was dropped.`;
  },
};

export type DndScopeMessages = typeof dndMessages;

type OptionalWords =
  | "overZone"
  | "refusedZone"
  | "droppedZone"
  | "droppedFree"
  | "group"
  | "combine"
  | "combined"
  | "undone"
  | "redone"
  | "filesDropped"
  | "depth"
  | "full"
  | "pinned"
  | "roleDescription";

export type DndMessages = Omit<DndScopeMessages, OptionalWords> &
  Partial<Pick<DndScopeMessages, OptionalWords>>;

declare module "../controls/messages" {
  interface ComponentMessages {
    dnd: DndScopeMessages;
  }
}
