import { bindTouchDrag } from "@/components/gelatin/styles/bind-touch-drag";
import { createSizeObserver } from "@/components/gelatin/styles/observe-size";
import {
  announce,
  bindDrag,
  type BindDragOptions,
  createUndoStack,
  elements,
  type PrimitiveContext,
} from "@ui-sdk/core";
import { numberFormatter } from "@ui-sdk/core/number";
import { createAtom } from "@xstate/store";
import { cancelFrame, type FrameData, frame } from "motion";

import {
  NO_INTENT,
  nextIntent,
  planScroll,
  reachOf,
  runScroll,
  type ScrollIntent,
  type ScrollReach,
  type ScrollPlan,
  scrollableAncestors,
} from "./dnd-auto-scroll";
import {
  boardCollision,
  COLLISION_DETECTORS,
  type CollisionArgs,
  type CollisionDetector,
  type CollisionName,
  type DndDroppable,
  pointerWithin,
  rectIntersection,
} from "./dnd-collision";
import {
  afterCommit,
  clearDrawn,
  draw,
  drawnOffset,
  markPage,
  onControl,
  placeOverlayAt,
  preventDefault,
  raise,
  swallowClick,
  transitionOf,
} from "./dnd-dom";
import type { DndDriver } from "./dnd-driver";
import { DND_FEELS, type DndFeelName, type DndScrollFeel, type DndTiming } from "./dnd-feel";
import {
  arrayMove,
  arraySwap,
  type DndPoint,
  type DndRect,
  type DndTransform,
  fromDomRect,
  rectOf,
  translateRect,
} from "./dnd-geometry";
import { type DndArrow, isArrow, keyboardStep, travelEdge } from "./dnd-keyboard";
import {
  asRecord,
  containerOf,
  type DndContainer,
  isList,
  moveItem,
  sameLists,
  inListOrder,
  reconcileDraft,
  reconcileOrder,
  withGroup,
  withoutGroup,
} from "./dnd-lists";
import { layoutRect, parseTranslate, windowRect } from "./dnd-measure";
import type { DndMessages } from "./dnd-messages";
import { applyModifiers, type DndModifier } from "./dnd-modifiers";
import { SORTING_STRATEGIES, type SortingName, type SortingStrategy } from "./dnd-strategies";

export type DndReason = "drag" | "keyboard" | "imperative" | "undo";

export type DndEvent = Readonly<{
  active: string;
  over: string | null;
  sensor: "pointer" | "keyboard";
  delta?: DndPoint;
  data?: DndData;
  overData?: DndData;
}>;

export type DndData =
  | string
  | number
  | boolean
  | null
  | readonly DndData[]
  | Readonly<{ [key: string]: DndData }>;

export type DndActivation = Readonly<{ distance?: number; delay?: number; tolerance?: number }>;

export type DndPress = Readonly<{ pointerType: string; handle: boolean }>;

export type DndProjection = Readonly<{ depth: number; parent: string | null }>;

export type DndDraft = Readonly<{
  active: string;
  kind: "item" | "container";
  sensor: "pointer" | "keyboard";
  items: readonly DndContainer[];
  group?: readonly string[];
}>;

export type DndRuntime = Readonly<{
  drag: DndDraft | null;
  zone: string | null;
  dropping: string | null;
  leaving: string | null;
  crossfade: boolean;
  landing: readonly DndContainer[] | null;
  pressed: string | null;
  handles: Readonly<Record<string, number>>;
  blocked: boolean;
  projection: DndProjection | null;
  target: DndHostTarget | null;
  combine: string | null;
  refusal: string | null;
  settling: string | null;
}>;

export type DndHostTarget = Readonly<{ key: string; data: unknown }>;

export type DndHostState = { dnd: DndRuntime; dndOver: string | null };

export function dndState(): DndHostState {
  return {
    dnd: {
      drag: null,
      zone: null,
      dropping: null,
      leaving: null,
      crossfade: false,
      landing: null,
      pressed: null,
      handles: {},
      blocked: false,
      projection: null,
      target: null,
      combine: null,
      refusal: null,
      settling: null,
    },
    dndOver: null,
  };
}

export type DndSettings = Readonly<{
  detector?: CollisionDetector;
  preventActivation?: (target: EventTarget | null, item: Element) => boolean;
  feel?: DndFeelName;
  strategy?: SortingName;
  collision?: CollisionName | "board";
  overlay?: boolean;
  distance?: number;
  activation?: DndActivation;
  activationFor?: (press: DndPress) => DndActivation;
  modifiers?: readonly DndModifier[];
  autoScroll?: boolean;
  scroll?: Partial<DndScrollFeel>;
  cancelDrop?: (event: DndEvent) => boolean | Promise<boolean>;
  transition?: DndTiming | null;
  dropAnimation?: DndTiming | null;
  disabled?: boolean;
  overlaySize?: "item" | "content";
  dropKeyframes?: (args: Readonly<{ from: DndPoint; to: DndPoint }>) => Keyframe[];
  combine?: boolean;
  springDelay?: number;
  haptics?: boolean;
  tilt?: boolean;
  indicator?: boolean;
  glide?: boolean;
  keyStep?: number;
  locale?: string;
}>;

export type DndTarget = Readonly<{
  active: string;
  kind: "item" | "container";
  list: string;
  index: number;
  lists: readonly DndContainer[];
  projection: DndProjection | null;
}>;

export type DndCommit = Readonly<{
  reason: DndReason;
  active: string;
  kind: "item" | "container";
  from: string;
  to: string;
  index: number;
  projection: DndProjection | null;
  target: unknown;
  group?: readonly string[];
}>;

export type DndFiles = Readonly<{
  files: readonly File[];
  zone: string | null;
  list: string | null;
  index: number;
}>;

export type DndCombine = Readonly<{
  active: string;
  target: string;
  sensor: "pointer" | "keyboard";
  group?: readonly string[];
}>;

export type DndDrop = Readonly<{
  active: string;
  zone: string | null;
  delta: DndPoint;
  sensor: "pointer" | "keyboard";
  data?: DndData;
  zoneData?: DndData;
  group?: readonly string[];
}>;

export type DndLayoutArgs = Readonly<{
  active: string;
  sensor: "pointer" | "keyboard";
  rect: DndRect;
  initialRect: DndRect;
  rects: ReadonlyMap<string, DndRect>;
}>;

export type DndLayout = Readonly<{
  rects: ReadonlyMap<string, DndRect>;
  valid: boolean;
  target: DndHostTarget;
}>;

export type DndResolveArgs = Readonly<{
  active: string;
  over: string | null;
  point: DndPoint | null;
  rect: DndRect;
  draft: DndDraft;
}>;

export type DndProjectArgs = Readonly<{
  active: string;
  over: string;
  lists: readonly DndContainer[];
  offsetX: number;
}>;

export type DndEventHandlers = Readonly<{
  onDragStart?: (event: DndEvent) => void;
  onDragMove?: (event: DndEvent) => void;
  onDragOver?: (event: DndEvent) => void;
  onDragEnd?: (event: DndEvent) => void;
  onDragCancel?: (event: DndEvent) => void;
}>;

export type CreateDndOptions<State extends DndHostState> = Readonly<{
  slots: Readonly<{
    root: string;
    item: string;
    container?: string;
    handle?: string;
    overlay?: string;
    zone?: string;
    indicator?: string;
  }>;
  lists: (state: State) => readonly DndContainer[];
  commit: (lists: DndContainer[], details: DndCommit) => boolean;
  settings: () => DndSettings;
  strategy?: (list: string) => SortingStrategy | undefined;
  accepts?: (zone: string, active: string) => boolean;
  group?: (active: string) => readonly string[] | undefined;
  files?: (details: DndFiles) => void;
  takesFiles?: () => boolean;
  focusAfterDrop?: (active: string) => HTMLElement | undefined;
  merge?: (details: DndCombine) => void;
  spring?: (target: string) => void;
  refusal?: (target: DndTarget) => string | undefined;
  dataOf?: (id: string) => DndData | undefined;
  canBeOver?: (id: string) => boolean;
  drop?: (details: DndDrop) => void;
  beforeStart?: (id: string) => boolean;
  canDrag?: (id: string) => boolean;
  canDrop?: (target: DndTarget) => boolean;
  draft?: (lists: readonly DndContainer[], active: string) => readonly DndContainer[];
  project?: (args: DndProjectArgs) => DndProjection | null;
  keyboardOffset?: (arrow: DndArrow) => DndPoint | undefined;
  keyboardTarget?: (
    args: Readonly<{
      key: string;
      active: string;
      rect: DndRect;
      shiftKey: boolean;
      altKey: boolean;
      metaKey: boolean;
      ctrlKey: boolean;
    }>,
  ) => DndPoint | undefined;
  crossLists?: boolean;
  resolve?: (
    args: DndResolveArgs,
  ) => Readonly<{ over: string | null; target: DndHostTarget | null }> | undefined;
  layout?: (args: DndLayoutArgs) => DndLayout | null;
  label?: (id: string) => string | undefined;
  messages: () => DndMessages;
  instructions: () => string | undefined;
  events?: () => DndEventHandlers;
}>;

type DndSession = Readonly<{
  el: HTMLElement;
  activator: HTMLElement;
  initialRect: DndRect;
  origin: DndPoint;
  point: DndPoint;
  rects: ReadonlyMap<string, DndRect>;
  layout: DndRect;
  containerRect: DndRect | null;
  holder: Element | null;
  stale: boolean;
  last: string | null;
  moved: boolean;
  intent: ScrollIntent;
  scrollers: readonly Element[];
  scrolledOver: string | null;
  from: readonly DndContainer[];
  reach: ReadonlyMap<Element, ScrollReach>;
  scrolled: ReadonlyMap<Element, DndPoint>;
  members: ReadonlyMap<Element, ReadonlySet<string>>;
  overlayRect: DndRect | null;
}>;

const LANDING_WAIT = 1500;

const FREE_KEY_STEP: Readonly<Record<DndArrow, DndPoint>> = {
  ArrowUp: { x: 0, y: -25 },
  ArrowDown: { x: 0, y: 25 },
  ArrowLeft: { x: -25, y: 0 },
  ArrowRight: { x: 25, y: 0 },
};

function isFree(draft: DndDraft) {
  return draft.kind === "item" && containerOf(draft.items, draft.active) === undefined;
}

function hostCall<Result>(call: () => Result): Result | undefined {
  try {
    return call();
  } catch (cause) {
    reportError(new Error("Drag and drop: a host callback threw.", { cause }));
    return undefined;
  }
}

type UndoEntry = Readonly<{ lists: readonly DndContainer[]; active: string }>;

function carriesFiles(event: DragEvent) {
  return event.dataTransfer?.types.includes("Files") === true;
}

function count(value: number, locale?: string) {
  return numberFormatter(locale).format(value);
}

function moveAcross(
  draft: DndDraft,
  over: string,
  rect: DndRect,
  rects: ReadonlyMap<string, DndRect>,
  rowOf: (list: string) => boolean = () => false,
) {
  if (draft.kind !== "item") {
    return null;
  }
  const from = containerOf(draft.items, draft.active);
  const to = isList(draft.items, over)
    ? draft.items.find((container) => {
        return container.id === over;
      })
    : containerOf(draft.items, over);
  if (from === undefined || to === undefined || from.id === to.id) {
    return null;
  }
  const hitRect = rects.get(over);
  const at = to.items.indexOf(over);
  const neighbours = [to.items[at + 1], to.items[at - 1]].map((id) => {
    return id === undefined ? undefined : rects.get(id);
  });
  const inLine = (other: DndRect | undefined) => {
    return (
      other !== undefined &&
      hitRect !== undefined &&
      other.top < hitRect.bottom - 1 &&
      hitRect.top < other.bottom - 1
    );
  };
  const [next, previous] = neighbours;
  const wraps = at !== -1 && (inLine(next) || inLine(previous));
  const row = rowOf(to.id) || wraps;
  const first = to.items[0] === undefined ? undefined : rects.get(to.items[0]);
  const last = to.items.at(-1) === undefined ? undefined : rects.get(to.items.at(-1) ?? "");
  const leftward = wraps
    ? (inLine(next) && next !== undefined && hitRect !== undefined && next.left < hitRect.left) ||
      (inLine(previous) &&
        previous !== undefined &&
        hitRect !== undefined &&
        previous.left > hitRect.left)
    : row && first !== undefined && last !== undefined && last.left < first.left;
  const middle = row ? rect.left + rect.width / 2 : rect.top + rect.height / 2;
  const hitMiddle =
    hitRect === undefined
      ? middle
      : row
        ? hitRect.left + hitRect.width / 2
        : hitRect.top + hitRect.height / 2;
  const below = hitRect !== undefined && (leftward ? middle < hitMiddle : middle > hitMiddle);
  const index = isList(draft.items, over)
    ? below
      ? to.items.length
      : 0
    : to.items.indexOf(over) + (below ? 1 : 0);
  const items = moveItem(draft.items, draft.active, to.id, index);
  return { draft: { ...draft, items }, list: to.id, index };
}

function settle(draft: DndDraft, over: string | null, swap = false) {
  if (over === null || over === draft.active) {
    const at = containerOf(draft.items, draft.active);
    return {
      lists: draft.items,
      list: draft.kind === "container" ? "" : (at?.id ?? ""),
      index:
        draft.kind === "container"
          ? draft.items.findIndex((list) => {
              return list.id === draft.active;
            })
          : (at?.items.indexOf(draft.active) ?? -1),
    };
  }
  if (draft.kind === "container") {
    const ids = draft.items.map((container) => {
      return container.id;
    });
    const from = ids.indexOf(draft.active);
    const to = ids.indexOf(over);
    return from === -1 || to === -1
      ? { lists: draft.items, list: "", index: from }
      : { lists: arrayMove(draft.items, from, to), list: "", index: to };
  }
  const list = containerOf(draft.items, draft.active);
  const to = list?.items.indexOf(over) ?? -1;
  if (list === undefined || to === -1) {
    return {
      lists: draft.items,
      list: list?.id ?? "",
      index: list?.items.indexOf(draft.active) ?? -1,
    };
  }
  return {
    lists: draft.items.map((container) => {
      return container.id === list.id
        ? {
            id: container.id,
            items: (swap ? arraySwap : arrayMove)(
              container.items,
              container.items.indexOf(draft.active),
              to,
            ),
          }
        : container;
    }),
    list: list.id,
    index: to,
  };
}

function sameProjection(a: DndProjection | null, b: DndProjection | null) {
  return a === b || (a !== null && b !== null && a.depth === b.depth && a.parent === b.parent);
}

export function createDnd<State extends DndHostState>(
  context: Pick<
    PrimitiveContext<unknown, State, string>,
    "store" | "element" | "parts" | "onDestroy"
  >,
  options: CreateDndOptions<State>,
) {
  const { slots } = options;
  const session = createAtom<DndSession | null>(null);
  const input = createAtom<Readonly<{ stop: () => void }> | null>(null);
  const letGoOfPress = () => {
    input.get()?.stop();
    input.set(null);
    if (runtime().pressed !== null) {
      setRuntime({ pressed: null });
    }
  };
  const scrolling = createAtom<ScrollPlan | null>(null);
  const flights = createAtom<readonly Animation[]>([]);
  const handleChanges = createAtom<Readonly<Record<string, number>> | null>(null);
  const countHandle = (key: string, by: number) => {
    const waiting = handleChanges.get();
    if (waiting === null) {
      queueMicrotask(() => {
        const changes = handleChanges.get() ?? {};
        handleChanges.set(null);
        const handles = new Map(Object.entries(runtime().handles));
        for (const [id, change] of Object.entries(changes)) {
          const total = (handles.get(id) ?? 0) + change;
          if (total > 0) {
            handles.set(id, total);
          } else {
            handles.delete(id);
          }
        }
        setRuntime({ handles: Object.fromEntries(handles) });
      });
    }
    const before = waiting !== null && Object.hasOwn(waiting, key) ? (waiting[key] ?? 0) : 0;
    handleChanges.set({ ...waiting, [key]: before + by });
  };
  const inFlight = createAtom<Readonly<{ flight: Animation; fade?: Animation }> | null>(null);
  const releasing = createAtom<Readonly<{ run: () => void }> | null>(null);
  const scrollerKinds = createAtom<Readonly<{ kinds: Map<Element, number> }>>({ kinds: new Map() });
  const landingTimer = createAtom<Readonly<{ id: ReturnType<typeof setTimeout> }> | null>(null);
  const springing = createAtom<Readonly<{
    timer: ReturnType<typeof setTimeout>;
    at: string;
  }> | null>(null);
  const scrollSince = createAtom(0);
  const moves = createUndoStack<UndoEntry>(
    { lists: options.lists(context.store.get()), active: "" },
    { limit: 50 },
  );
  const latest = createAtom<UndoEntry>({ lists: options.lists(context.store.get()), active: "" });
  const zoom = createAtom(1);
  const local = (transform: DndTransform | null): DndTransform | null => {
    const by = zoom.get();
    return transform === null || by === 1
      ? transform
      : { ...transform, x: transform.x / by, y: transform.y / by };
  };
  const drawnOnScreen = (el: HTMLElement) => {
    const { x, y } = drawnOffset(el);
    const by = zoom.get();
    return { x: x * by, y: y * by };
  };
  const tiltAt = createAtom<Readonly<{
    x: number;
    time: number;
    rest: ReturnType<typeof setTimeout> | undefined;
  }> | null>(null);
  const lean = (overlay: HTMLElement, x: number) => {
    const now = performance.now();
    const last = tiltAt.get();
    clearTimeout(last?.rest);
    const speed = last === null || now - last.time <= 0 ? 0 : (x - last.x) / (now - last.time);
    const angle = Math.max(-6, Math.min(6, speed * 6));
    overlay.style.setProperty("--dnd-tilt", `${angle.toFixed(2)}deg`);
    tiltAt.set({
      x,
      time: now,
      rest: setTimeout(() => {
        overlay.style.setProperty("--dnd-tilt", "0deg");
      }, 80),
    });
  };
  const sizes = createAtom<Readonly<{ stop: () => void }> | null>(null);
  const spoken = createAtom<Readonly<{ timer: ReturnType<typeof setTimeout> }> | null>(null);
  const idle = createAtom<Readonly<{ lists: readonly DndContainer[] }> | null>(null);
  const rest = createAtom<ReadonlyMap<string, DndPoint> | null>(null);
  const lastDrop = createAtom<Readonly<{ lists: readonly DndContainer[] }> | null>(null);
  const scrollerBox = createAtom<Readonly<{
    el: HTMLElement;
    scroller: Element | undefined;
  }> | null>(null);
  const seen = createAtom<Readonly<{ lists: readonly DndContainer[] }> | null>(null);

  const runtime = () => {
    return context.store.get().dnd;
  };
  const setRuntime = (next: Partial<DndRuntime>, over?: string | null) => {
    const merged = { ...runtime(), ...next };
    const patch: Partial<DndHostState> = {
      dnd: merged.blocked ? merged : { ...merged, refusal: null },
    };
    if (over !== undefined) {
      patch.dndOver = over;
    }
    context.store.set(patch as Partial<State>);
  };
  const settings = () => {
    return options.settings();
  };
  const feel = () => {
    return DND_FEELS[settings().feel ?? "dnd-kit"];
  };
  const scrollFeel = () => {
    return { ...feel().scroll, ...settings().scroll };
  };
  const indicatorOn = () => {
    return settings().indicator === true;
  };
  const overlayOn = () => {
    return settings().overlay === true && slots.overlay !== undefined;
  };
  const sortTiming = () => {
    const { transition } = settings();
    return transition === undefined ? feel().sort : transition;
  };
  const dropTiming = () => {
    const { dropAnimation } = settings();
    return dropAnimation === undefined ? feel().drop : dropAnimation;
  };
  const committed = () => {
    return options.lists(context.store.get());
  };
  const shown = () => {
    return runtime().drag?.items ?? runtime().landing ?? committed();
  };
  const root = () => {
    return context.element(slots.root) ?? undefined;
  };
  const itemEl = (id: string) => {
    return context.element(slots.item, id) ?? undefined;
  };
  const focusAfterRemoval = (active: string, lists: readonly DndContainer[]) => {
    const list = containerOf(lists, active)?.items ?? [];
    const at = list.indexOf(active);
    const near = [...list.slice(at + 1), ...list.slice(0, Math.max(0, at)).toReversed()];
    for (const id of near) {
      const el = itemEl(id);
      if (el?.isConnected === true) {
        const handle = el.querySelector<HTMLElement>("[data-dnd-handle]");
        (handle ?? el).focus({ preventScroll: true });
        return;
      }
    }
    const area = root();
    if (area instanceof HTMLElement) {
      if (!area.hasAttribute("tabindex")) {
        area.setAttribute("tabindex", "-1");
      }
      area.focus({ preventScroll: true });
    }
  };
  const containerEl = (id: string) => {
    return slots.container === undefined
      ? undefined
      : (context.element(slots.container, id) ?? undefined);
  };
  const overlayEl = () => {
    return slots.overlay === undefined ? undefined : (context.element(slots.overlay) ?? undefined);
  };
  const zoneEl = (id: string) => {
    return slots.zone === undefined ? undefined : (context.element(slots.zone, id) ?? undefined);
  };
  const isContainer = (id: string) => {
    return isList(shown(), id);
  };
  const elOf = (id: string) => {
    return isContainer(id) ? containerEl(id) : (itemEl(id) ?? zoneEl(id));
  };
  const label = (id: string) => {
    return options.label?.(id) ?? id;
  };
  const strategyOf = (list: string) => {
    return options.strategy?.(list) ?? SORTING_STRATEGIES[settings().strategy ?? "vertical"];
  };
  const isRow = (list: string) => {
    return strategyOf(list) === SORTING_STRATEGIES.horizontal;
  };
  const swaps = (draft: DndDraft) => {
    const list = draft.kind === "item" ? containerOf(draft.items, draft.active) : undefined;
    return list !== undefined && strategyOf(list.id) === SORTING_STRATEGIES.swap;
  };
  const emit = (name: keyof DndEventHandlers, event: DndEvent) => {
    const handler = options.events?.()[name];
    if (handler === undefined) {
      return;
    }
    hostCall(() =>
      handler(
        options.dataOf === undefined
          ? event
          : {
              ...event,
              data: options.dataOf(event.active),
              overData: event.over === null ? undefined : options.dataOf(event.over),
            },
      ),
    );
  };

  const placeOf = (id: string, value = shown()) => {
    if (isList(value, id)) {
      const index = value.findIndex((container) => {
        return container.id === id;
      });
      return {
        position: count(index + 1, settings().locale),
        total: count(value.length, settings().locale),
        container: options.messages().board,
      };
    }
    const container = containerOf(value, id);
    return {
      position: count((container?.items.indexOf(id) ?? 0) + 1, settings().locale),
      total: count(container?.items.length ?? 0, settings().locale),
      container: container === undefined ? "" : label(container.id),
    };
  };

  const droppableEls = () => {
    const found: (readonly [id: string, el: HTMLElement])[] = [];
    if (slots.container !== undefined) {
      for (const part of elements(context, slots.container)) {
        found.push([part.key, part.el]);
      }
    }
    for (const part of elements(context, slots.item)) {
      found.push([part.key, part.el]);
    }
    return found;
  };

  const zoneHit = (current: DndSession, draft: DndDraft, rect: DndRect) => {
    if (slots.zone === undefined) {
      return undefined;
    }
    const zones: DndDroppable[] = [];
    for (const part of elements(context, slots.zone)) {
      const zoneRect = current.rects.get(part.key);
      if (zoneRect !== undefined && part.key !== draft.active) {
        zones.push({ id: part.key, rect: zoneRect, kind: "container", container: undefined });
      }
    }
    const args = {
      active: draft.active,
      collisionRect: rect,
      pointer: draft.sensor === "pointer" ? current.point : null,
      droppables: zones,
    };
    return (draft.sensor === "pointer" ? pointerWithin(args) : rectIntersection(args))[0]?.id;
  };

  const boxOf = (el: HTMLElement) => {
    const { transition } = el.style;
    const still =
      el.style.translate === "" &&
      el.style.scale === "" &&
      (transition === "" || transition === "none") &&
      flights.get().length === 0;
    return still ? fromDomRect(el.getBoundingClientRect()) : layoutRect(el, zoom.get());
  };

  const relocate = (current: DndSession, active?: string): DndSession => {
    const { drag: draft, dropping } = runtime();
    const id = active ?? draft?.active ?? dropping;
    if (current.el.isConnected || id === null) {
      return current;
    }
    const found = elOf(id);
    if (found === undefined) {
      return current;
    }
    raise(current.el, false);
    if (!overlayOn()) {
      raise(found, true);
    }
    const origin = current.el.style.getPropertyValue("--dnd-origin");
    if (origin !== "") {
      found.style.setProperty("--dnd-origin", origin);
    }
    const handle = found.querySelector<HTMLElement>(`[data-dnd-handle="${CSS.escape(id)}"]`);
    const activator = current.activator === current.el ? found : (handle ?? found);
    const doc = found.ownerDocument;
    if (
      draft?.sensor === "keyboard" &&
      !current.activator.isConnected &&
      (doc.activeElement === null || doc.activeElement === doc.body)
    ) {
      activator.focus({ preventScroll: true });
    }
    return { ...current, el: found, activator };
  };

  const measure = (current: DndSession): DndSession => {
    const rects = new Map<string, DndRect>();
    for (const [id, el] of droppableEls()) {
      rects.set(id, boxOf(el));
    }
    if (slots.zone !== undefined) {
      for (const part of elements(context, slots.zone)) {
        rects.set(part.key, fromDomRect(part.el.getBoundingClientRect()));
      }
    }
    const moved = relocate(current);
    const { holder } = moved;
    const scrolled = new Map<Element, DndPoint>();
    for (const scroller of new Set([...current.scrolled.keys(), ...current.scrollers])) {
      scrolled.set(scroller, { x: scroller.scrollLeft, y: scroller.scrollTop });
    }
    return {
      ...moved,
      scrolled,
      members: new Map(),
      rects,
      layout: boxOf(moved.el),
      containerRect:
        holder === null
          ? null
          : holder instanceof HTMLElement
            ? boxOf(holder)
            : fromDomRect(holder.getBoundingClientRect()),
      stale: false,
    };
  };

  const droppablesFor = (current: DndSession, draft: DndDraft): DndDroppable[] => {
    const board = settings().collision === "board";
    const found: DndDroppable[] = [];
    for (const container of draft.items) {
      const rect = current.rects.get(container.id);
      if (rect !== undefined && (draft.kind === "container" || board)) {
        found.push({ id: container.id, rect, kind: "container", container: undefined });
      }
      if (draft.kind === "item") {
        for (const id of container.items) {
          const itemRect = current.rects.get(id);
          if (
            itemRect !== undefined &&
            (id === draft.active || options.canBeOver?.(id) !== false)
          ) {
            found.push({ id, rect: itemRect, kind: "item", container: container.id });
          }
        }
      }
    }
    return found;
  };

  const scrollerRectOf = (current: DndSession) => {
    const cached = scrollerBox.get();
    const scroller =
      cached?.el === current.el ? cached.scroller : scrollableAncestors(current.el)[0];
    if (cached?.el !== current.el) {
      scrollerBox.set({ el: current.el, scroller });
    }
    const view = current.el.ownerDocument.defaultView;
    return scroller === undefined || scroller === scroller.ownerDocument.scrollingElement
      ? windowRect(view)
      : fromDomRect(scroller.getBoundingClientRect());
  };

  const collisionRectOf = (current: DndSession) => {
    const keyboard = runtime().drag?.sensor === "keyboard";
    const modifiers = settings().modifiers ?? [];
    if (modifiers.length === 0) {
      return translateRect(current.initialRect, {
        x: current.point.x - current.origin.x,
        y: current.point.y - current.origin.y,
      });
    }
    const delta = applyModifiers(modifiers, {
      delta: { x: current.point.x - current.origin.x, y: current.point.y - current.origin.y },
      activeRect: current.initialRect,
      origin: keyboard ? null : current.origin,
      containerRect: current.containerRect,
      get windowRect() {
        return windowRect(current.el.ownerDocument.defaultView);
      },
      get scrollerRect() {
        return scrollerRectOf(current);
      },
    });
    return translateRect(current.initialRect, delta);
  };

  const drawSort = (current: DndSession, flip?: ReadonlyMap<string, DndRect>) => {
    const draft = runtime().drag;
    if (draft === null) {
      return;
    }
    const over = context.store.get().dndOver;
    const transition = transitionOf(sortTiming());
    const overlay = overlayOn();
    const lists =
      draft.kind === "container"
        ? [{ id: "", items: draft.items.map((container) => container.id) }]
        : draft.items;
    for (const list of lists) {
      const rects = list.items.map((id) => {
        return current.rects.get(id) ?? current.initialRect;
      });
      const activeIndex = list.items.indexOf(draft.active);
      const overIndex = over === null ? -1 : list.items.indexOf(over);
      const strategy =
        draft.kind === "container"
          ? SORTING_STRATEGIES[settings().strategy === "vertical" ? "vertical" : "horizontal"]
          : strategyOf(list.id);
      for (const [index, id] of list.items.entries()) {
        const el = draft.kind === "container" ? containerEl(id) : itemEl(id);
        if (el === undefined || (id === draft.active && !overlay)) {
          continue;
        }
        const transform =
          activeIndex === -1 || overIndex === -1
            ? null
            : indicatorOn()
              ? null
              : strategy({ rects, activeRect: current.initialRect, activeIndex, overIndex, index });
        const was = flip?.get(id);
        const layout = current.rects.get(id);
        if (was !== undefined && layout !== undefined) {
          draw(
            el,
            local({ x: was.left - layout.left, y: was.top - layout.top, scaleX: 1, scaleY: 1 }),
            "none",
          );
          continue;
        }
        draw(el, local(transform), transition);
      }
    }
    if (flip !== undefined && flip.size > 0) {
      getComputedStyle(current.el).getPropertyValue("translate");
      drawSort(current);
    }
    drawIndicator(current);
  };

  const indicatedPlace = (current: DndSession, draft: DndDraft, over: string | null) => {
    const home = containerOf(draft.items, draft.active);
    const there = over === null ? undefined : containerOf(draft.items, over);
    if (
      over !== null &&
      (isList(draft.items, over) || (there !== undefined && there.id !== home?.id))
    ) {
      const across = moveAcross(draft, over, collisionRectOf(current), current.rects, isRow);
      if (across !== null) {
        return { lists: across.draft.items, list: across.list, index: across.index };
      }
    }
    return settle(draft, over, swaps(draft));
  };

  const drawIndicator = (current: DndSession) => {
    const line = slots.indicator === undefined ? undefined : context.element(slots.indicator);
    if (line === undefined || line === null) {
      return;
    }
    const draft = runtime().drag;
    const over = context.store.get().dndOver;
    const place =
      draft === null || draft.kind !== "item" ? null : indicatedPlace(current, draft, over);
    const list = place === null ? undefined : place.lists.find((one) => one.id === place.list);
    const home = draft === null ? undefined : containerOf(draft.items, draft.active);
    const unchanged =
      draft === null ||
      place === null ||
      (place.list === home?.id && place.index === home.items.indexOf(draft.active));
    if (list === undefined || unchanged) {
      line.toggleAttribute("data-active", false);
      return;
    }
    const others = list.items.filter((id) => id !== draft.active);
    const before = others[place.index - 1];
    const after = others[place.index];
    const beforeRect = before === undefined ? undefined : current.rects.get(before);
    const afterRect = after === undefined ? undefined : current.rects.get(after);
    const edge = beforeRect ?? afterRect ?? current.rects.get(list.id);
    if (edge === undefined) {
      line.toggleAttribute("data-active", false);
      return;
    }
    const row = strategyOf(list.id) === SORTING_STRATEGIES.horizontal;
    const { style } = line;
    style.position = "fixed";
    style.top = "0";
    style.left = "0";
    if (row) {
      const head = others[0] === undefined ? undefined : current.rects.get(others[0]);
      const tail = others.at(-1) === undefined ? undefined : current.rects.get(others.at(-1) ?? "");
      const leftward = head !== undefined && tail !== undefined && tail.left < head.left;
      const x =
        beforeRect !== undefined && afterRect !== undefined
          ? leftward
            ? (beforeRect.left + afterRect.right) / 2
            : (beforeRect.right + afterRect.left) / 2
          : beforeRect === undefined
            ? leftward
              ? edge.right + 4
              : edge.left - 4
            : leftward
              ? edge.left - 4
              : edge.right + 4;
      style.width = "";
      style.height = `${edge.height}px`;
      style.translate = `${x}px ${edge.top}px`;
    } else {
      const y =
        beforeRect !== undefined && afterRect !== undefined
          ? (beforeRect.bottom + afterRect.top) / 2
          : beforeRect === undefined
            ? edge.top - 4
            : edge.bottom + 4;
      style.height = "";
      style.width = `${edge.width}px`;
      style.translate = `${edge.left}px ${y}px`;
    }
    line.toggleAttribute("data-active", true);
    line.toggleAttribute("data-row", row);
  };

  const drawActive = (current: DndSession, rect: DndRect) => {
    const keyboard = runtime().drag?.sensor === "keyboard";
    if (overlayOn()) {
      const overlay = overlayEl();
      if (overlay !== undefined && !keyboard && settings().tilt === true) {
        lean(overlay, rect.left);
      }
      const start = current.initialRect;
      if (overlay !== undefined && current.overlayRect !== null) {
        draw(
          overlay,
          { x: rect.left - start.left, y: rect.top - start.top, scaleX: 1, scaleY: 1 },
          keyboard ? transitionOf(feel().keyboard) : "none",
        );
      }
      return;
    }
    draw(
      current.el,
      local({
        x: rect.left - current.layout.left,
        y: rect.top - current.layout.top,
        scaleX: 1,
        scaleY: 1,
      }),
      keyboard
        ? transitionOf(settings().feel === "dnd-kit-v6" ? sortTiming() : feel().keyboard)
        : "none",
    );
  };

  const allowed = (
    draft: DndDraft,
    target: Readonly<{ lists: readonly DndContainer[]; list: string; index: number }>,
    projection: DndProjection | null,
  ) => {
    const lists =
      draft.group === undefined ? target.lists : withGroup(target.lists, draft.group, draft.active);
    return (
      hostCall(() =>
        options.canDrop?.({
          active: draft.active,
          kind: draft.kind,
          list: target.list,
          index: target.index,
          lists,
          projection,
        }),
      ) ?? true
    );
  };

  const glideParts = (draft: DndDraft) => {
    return draft.kind === "container" && slots.container !== undefined
      ? elements(context, slots.container)
      : elements(context, slots.item);
  };

  const visualRects = (current: DndSession) => {
    const rects = new Map<string, DndRect>();
    const draft = runtime().drag;
    const parts = draft === null ? elements(context, slots.item) : glideParts(draft);
    for (const part of parts) {
      const layout = current.rects.get(part.key);
      const own = drawnOnScreen(part.el);
      rects.set(
        part.key,
        layout === undefined
          ? fromDomRect(part.el.getBoundingClientRect())
          : translateRect(layout, own),
      );
    }
    return rects;
  };

  const projectionOf = (current: DndSession, draft: DndDraft, over: string | null) => {
    if (options.project === undefined || draft.kind !== "item") {
      return null;
    }
    const rect = collisionRectOf(current);
    const { project } = options;
    return (
      hostCall(() =>
        project({
          active: draft.active,
          over: over ?? draft.active,
          lists: draft.items,
          offsetX: rect.left - current.initialRect.left,
        }),
      ) ?? null
    );
  };

  const stepLayout = (current: DndSession, draft: DndDraft, rect: DndRect) => {
    const result = hostCall(() =>
      options.layout?.({
        active: draft.active,
        sensor: draft.sensor,
        rect,
        initialRect: current.initialRect,
        rects: current.rects,
      }),
    );
    if (result === undefined || result === null) {
      drawActive(current, rect);
      return;
    }
    const { dnd } = context.store.get();
    if (result.target.key !== dnd.target?.key || result.valid === dnd.blocked) {
      setRuntime({ target: result.target, blocked: !result.valid });
      const transition = transitionOf(sortTiming());
      for (const [id, to] of result.rects) {
        const el = itemEl(id);
        const from = current.rects.get(id);
        if (id === draft.active || el === undefined || from === undefined) {
          continue;
        }
        draw(
          el,
          local({ x: to.left - from.left, y: to.top - from.top, scaleX: 1, scaleY: 1 }),
          transition,
        );
      }
      emit("onDragOver", { active: draft.active, over: result.target.key, sensor: draft.sensor });
    }
    drawActive(current, rect);
  };

  const combineAt = (current: DndSession, draft: DndDraft, over: string | null) => {
    if (
      settings().combine !== true ||
      draft.sensor !== "pointer" ||
      draft.kind !== "item" ||
      over === null ||
      over === draft.active ||
      isList(draft.items, over)
    ) {
      return false;
    }
    const layout = current.rects.get(over);
    const el = itemEl(over);
    if (layout === undefined || el === undefined) {
      return false;
    }
    const shift = drawnOnScreen(el);
    const row =
      strategyOf(containerOf(draft.items, over)?.id ?? "") === SORTING_STRATEGIES.horizontal;
    const along = row
      ? current.point.x - layout.left - shift.x
      : current.point.y - layout.top - shift.y;
    const size = row ? layout.width : layout.height;
    if (along <= size / 4 || along >= (size * 3) / 4) {
      return false;
    }
    if (runtime().combine !== over) {
      setRuntime({ combine: over });
      sayPlace(options.messages().combine?.(label(draft.active), label(over)) ?? "", draft.sensor);
    }
    return true;
  };

  const listStep = (
    first: DndSession,
    draft: DndDraft,
    state: State,
    rect: DndRect,
    args: CollisionArgs,
  ) => {
    let current = first;
    const collision = settings().collision ?? "closestCenter";
    let over: string | null;
    if (collision === "board") {
      const hit = boardCollision(args, {
        items: asRecord(draft.items),
        last: current.last,
        movedToNewContainer: current.moved,
      });
      over = hit.hit;
      current = { ...current, last: hit.last };
    } else {
      over = (settings().detector ?? COLLISION_DETECTORS[collision])(args)[0]?.id ?? null;
    }
    const resolved = hostCall(() =>
      options.resolve?.({
        active: draft.active,
        over,
        point: draft.sensor === "pointer" ? current.point : null,
        rect,
        draft,
      }),
    );
    if (resolved !== undefined) {
      ({ over } = resolved);
      if (resolved.target?.key !== state.dnd.target?.key) {
        setRuntime({ target: resolved.target });
      }
    }
    const restList =
      over === null
        ? containerOf(draft.items, draft.active)?.id
        : isList(draft.items, over)
          ? over
          : containerOf(draft.items, over)?.id;
    armSpring(
      restList === undefined || restList === containerOf(committed(), draft.active)?.id
        ? null
        : restList,
    );
    if (combineAt(current, draft, over)) {
      session.set(current);
      return;
    }
    if (state.dnd.combine !== null) {
      setRuntime({ combine: null });
    }
    session.set(current);
    const across =
      over === null || options.crossLists === false || indicatorOn()
        ? null
        : moveAcross(draft, over, rect, current.rects, isRow);
    const projection = projectionOf(current, across?.draft ?? draft, over);
    const place =
      across === null
        ? indicatorOn()
          ? indicatedPlace(current, draft, over)
          : settle(draft, over, swaps(draft))
        : { lists: across.draft.items, list: across.list, index: across.index };
    const blocked = !allowed(across?.draft ?? draft, place, projection);
    if (blocked) {
      if (!state.dnd.blocked) {
        const why =
          hostCall(() =>
            options.refusal?.({
              active: draft.active,
              kind: draft.kind,
              list: place.list,
              index: place.index,
              lists:
                draft.group === undefined
                  ? place.lists
                  : withGroup(place.lists, draft.group, draft.active),
              projection,
            }),
          ) ?? null;
        setRuntime({ blocked: true, refusal: why });
        if (why !== null) {
          announce(why);
        }
      }
    } else if (across !== null) {
      const before = visualRects(current);
      session.set({ ...current, moved: true, stale: true, last: draft.active });
      setRuntime({ drag: across.draft, blocked: false, projection }, draft.active);
      emit("onDragOver", { active: draft.active, over, sensor: draft.sensor });
      const { position, total, container } = placeOf(draft.active, across.draft.items);
      sayPlace(
        options.messages().moved(label(draft.active), position, total, container),
        draft.sensor,
      );
      afterCommit(root(), () => {
        const next = session.get();
        if (next === null) {
          return;
        }
        const measured = measure(next);
        session.set(measured);
        drawSort(measured, before);
        drawActive(measured, collisionRectOf(measured));
        frame.read(() => {
          const settled = session.get();
          if (settled !== null) {
            session.set({ ...settled, moved: false });
          }
        });
      });
    } else {
      const changed = over !== state.dndOver;
      if (changed || state.dnd.blocked || !sameProjection(projection, state.dnd.projection)) {
        if (state.dnd.blocked || !sameProjection(projection, state.dnd.projection)) {
          setRuntime({ blocked: false, projection }, over);
        } else {
          context.store.set({ dndOver: over } as Partial<State>);
        }
      }
      if (!changed && !sameProjection(projection, state.dnd.projection) && projection !== null) {
        sayPlace(
          options
            .messages()
            .depth?.(label(draft.active), count(projection.depth + 1, settings().locale)) ?? "",
          draft.sensor,
        );
      }
      if (changed) {
        emit("onDragOver", { active: draft.active, over, sensor: draft.sensor });
        drawSort(current);
        if (over !== null) {
          const shownPlace = placeOf(draft.active, place.lists);
          sayPlace(
            options
              .messages()
              .moved(
                label(draft.active),
                shownPlace.position,
                shownPlace.total,
                shownPlace.container,
              ),
            draft.sensor,
          );
        }
      }
    }
  };

  const overZone = (draft: DndDraft, zone: string | null) => {
    const state = context.store.get();
    if (zone === state.dnd.zone && zone === state.dndOver) {
      return;
    }
    const refused = zone !== null && options.accepts?.(zone, draft.active) === false;
    armSpring(refused ? null : zone);
    setRuntime({ zone, blocked: refused, projection: null }, zone);
    emit("onDragOver", { active: draft.active, over: zone, sensor: draft.sensor });
    const current = session.get();
    if (current !== null) {
      drawSort(current);
    }
    if (zone !== null) {
      const words = options.messages();
      sayPlace(
        refused
          ? (words.refusedZone?.(label(draft.active), label(zone)) ?? "")
          : (words.overZone?.(label(draft.active), label(zone)) ?? ""),
        draft.sensor,
      );
    }
  };

  const step = () => {
    let current = session.get();
    const state = context.store.get();
    const draft = state.dnd.drag;
    if (current === null || draft === null) {
      return;
    }
    if (current.stale) {
      current = measure(current);
    }
    const rect = collisionRectOf(current);
    const { intent } = current;
    const wanted = intent.up || intent.down || intent.left || intent.right;
    if (
      draft.sensor === "pointer" &&
      wanted &&
      (current.scrollers.length === 0 || state.dndOver !== current.scrolledOver)
    ) {
      const target =
        state.dndOver === null || state.dndOver === draft.active
          ? current.el
          : (elOf(state.dndOver) ?? current.el);
      const found = scrollableAncestors(target, scrollerKinds.get().kinds);
      const known = current.reach;
      current = {
        ...current,
        scrollers: found,
        scrolledOver: state.dndOver,
        reach: new Map([...reachOf(found.filter((el) => !known.has(el))), ...known]),
      };
    }
    if (options.events?.().onDragMove !== undefined) {
      emit("onDragMove", {
        active: draft.active,
        over: state.dndOver,
        sensor: draft.sensor,
        delta: { x: current.point.x - current.origin.x, y: current.point.y - current.origin.y },
      });
    }
    const plan =
      draft.sensor === "pointer" && settings().autoScroll !== false
        ? planScroll(current.scrollers, current.point, current.intent, scrollFeel(), current.reach)
        : null;
    if (options.layout !== undefined) {
      session.set(current);
      stepLayout(current, draft, rect);
      setScrolling(plan);
      if (plan === null) {
        cancelFrame(scrollTick);
      } else {
        frame.update(scrollTick, true);
      }
      return;
    }
    const args = {
      active: draft.active,
      collisionRect: rect,
      pointer: draft.sensor === "pointer" ? current.point : null,
      droppables: droppablesFor(current, draft),
    };
    const zone = zoneHit(current, draft, rect);
    if (zone !== undefined || isFree(draft)) {
      session.set(current);
      overZone(draft, zone ?? null);
    } else {
      if (state.dnd.zone !== null) {
        setRuntime({ zone: null, blocked: false });
      }
      listStep(current, draft, context.store.get(), rect, args);
    }
    drawActive(current, rect);
    const stepped = session.get();
    if (indicatorOn() && stepped !== null) {
      drawIndicator(stepped);
    }
    setScrolling(plan);
    if (plan === null) {
      cancelFrame(scrollTick);
    } else {
      frame.update(scrollTick, true);
    }
  };

  const followScroll = (current: DndSession, scroller: Element | null): DndSession => {
    if (current.stale) {
      return current;
    }
    const was = scroller === null ? undefined : current.scrolled.get(scroller);
    if (scroller === null || was === undefined) {
      const scrolled = new Map(current.scrolled);
      if (scroller !== null) {
        scrolled.set(scroller, { x: Number.NaN, y: Number.NaN });
      }
      return { ...current, scrolled, stale: true };
    }
    const now = { x: scroller.scrollLeft, y: scroller.scrollTop };
    if (Number.isNaN(was.x)) {
      return { ...current, stale: true };
    }
    const by = { x: was.x - now.x, y: was.y - now.y };
    if (by.x === 0 && by.y === 0) {
      return current;
    }
    let inside = current.members.get(scroller);
    const members = new Map(current.members);
    if (inside === undefined) {
      const found = new Set<string>();
      for (const [id, el] of droppableEls()) {
        if (scroller.contains(el)) {
          found.add(id);
        }
      }
      if (slots.zone !== undefined) {
        for (const part of elements(context, slots.zone)) {
          if (scroller.contains(part.el)) {
            found.add(part.key);
          }
        }
      }
      inside = found;
      members.set(scroller, found);
    }
    const rects = new Map(current.rects);
    for (const id of inside) {
      const rect = rects.get(id);
      if (rect !== undefined) {
        rects.set(id, translateRect(rect, by));
      }
    }
    const scrolled = new Map([...current.scrolled, [scroller, now]]);
    const { holder } = current;
    return {
      ...current,
      rects,
      members,
      scrolled,
      layout: scroller.contains(current.el) ? translateRect(current.layout, by) : current.layout,
      containerRect:
        current.containerRect !== null && holder !== null && scroller.contains(holder)
          ? translateRect(current.containerRect, by)
          : current.containerRect,
    };
  };

  const scrollTick = (data: FrameData) => {
    const plan = scrolling.get();
    const current = session.get();
    if (plan === null || current === null) {
      cancelFrame(scrollTick);
      return;
    }
    const { ramp } = scrollFeel();
    const share =
      ramp === undefined || ramp <= 0
        ? 1
        : Math.min(1, (performance.now() - scrollSince.get()) / ramp);
    runScroll(plan, data.delta * share, scrollFeel());
    session.set(followScroll(current, plan.el));
    step();
  };

  const onScroll = (event: Event) => {
    const current = session.get();
    if (scrolling.get() !== null || current === null) {
      return;
    }
    const { target } = event;
    const scroller =
      target instanceof Document
        ? target.scrollingElement
        : target instanceof Element
          ? target
          : null;
    const next = followScroll(current, scroller);
    if (next !== current) {
      session.set(next);
      frame.update(step);
    }
  };

  const onResize = () => {
    const current = session.get();
    if (current !== null && !current.stale) {
      session.set({ ...current, stale: true });
      frame.update(step);
    }
  };

  const placeOverlay = (overlay: HTMLElement) => {
    const current = session.get();
    if (current === null || current.overlayRect === null) {
      prewarmOverlay(overlay);
      return;
    }
    const ownSize = settings().overlaySize === "content";
    placeOverlayAt(overlay, current.initialRect, ownSize);
    overlay.style.removeProperty("visibility");
    let placed = current;
    if (ownSize && runtime().drag?.sensor === "pointer") {
      const box = overlay.getBoundingClientRect();
      const left = current.origin.x - box.width / 2;
      const top = current.origin.y - box.height / 2;
      overlay.style.left = `${left}px`;
      overlay.style.top = `${top}px`;
      placed = { ...current, overlayRect: rectOf(left, top, box.width, box.height) };
      session.set(placed);
    }
    drawActive(placed, collisionRectOf(placed));
  };

  const prewarmOverlay = (overlay: HTMLElement) => {
    const { pressed, drag } = runtime();
    const item = pressed === null || drag !== null ? undefined : itemEl(pressed);
    if (item === undefined || overlay.matches(":popover-open")) {
      return;
    }
    overlay.style.visibility = "hidden";
    placeOverlayAt(
      overlay,
      fromDomRect(item.getBoundingClientRect()),
      settings().overlaySize === "content",
    );
  };

  const stopInput = () => {
    input.get()?.stop();
    input.set(null);
    seen.set(null);
    scrolling.set(null);
    cancelFrame(scrollTick);
    cancelFrame(step);
    sizes.get()?.stop();
    sizes.set(null);
    clearTimeout(tiltAt.get()?.rest);
    tiltAt.set(null);
    overlayEl()?.style.setProperty("--dnd-tilt", "0deg");
    armSpring(null);
    if (slots.indicator !== undefined) {
      context.element(slots.indicator)?.toggleAttribute("data-active", false);
    }
    const waiting = spoken.get();
    if (waiting !== null) {
      clearTimeout(waiting.timer);
      spoken.set(null);
    }
    session.get()?.el.ownerDocument.removeEventListener("scroll", onScroll, { capture: true });
  };

  const armSpring = (target: string | null) => {
    const waiting = springing.get();
    if (waiting?.at === target) {
      return;
    }
    if (waiting !== null) {
      clearTimeout(waiting.timer);
      springing.set(null);
    }
    if (target === null || options.spring === undefined) {
      return;
    }
    springing.set({
      at: target,
      timer: setTimeout(() => {
        springing.set(null);
        options.spring?.(target);
      }, settings().springDelay ?? 600),
    });
  };

  const setScrolling = (plan: ScrollPlan | null) => {
    if (plan !== null && scrolling.get() === null) {
      scrollSince.set(performance.now());
    }
    scrolling.set(plan);
  };

  const sayPlace = (text: string, sensor: "pointer" | "keyboard") => {
    const waiting = spoken.get();
    if (waiting !== null) {
      clearTimeout(waiting.timer);
      spoken.set(null);
    }
    if (sensor === "keyboard") {
      announce(text);
      return;
    }
    spoken.set({
      timer: setTimeout(() => {
        spoken.set(null);
        announce(text);
      }, 500),
    });
  };

  const watchSizes = () => {
    const primed = createAtom(false);
    const observer = createSizeObserver(() => {
      if (primed.get()) {
        onResize();
      } else {
        primed.set(true);
      }
    });
    for (const [, el] of droppableEls()) {
      observer.observe(el);
    }
    sizes.get()?.stop();
    sizes.set({ stop: observer.disconnect });
  };

  const clearAll = () => {
    for (const [, el] of droppableEls()) {
      clearDrawn(el);
    }
  };

  const teardown = () => {
    const current = session.get();
    if (current !== null) {
      raise(current.el, false);
      current.el.style.removeProperty("--dnd-origin");
    }
    inFlight.get()?.flight.cancel();
    inFlight.get()?.fade?.cancel();
    inFlight.set(null);
    releasing.get()?.run();
    clearAll();
    session.set(null);
    const { drag, dropping, settling, leaving } = runtime();
    if (drag !== null || dropping !== null || settling !== null || leaving !== null) {
      setRuntime(
        {
          drag: null,
          dropping: null,
          leaving: null,
          crossfade: false,
          landing: null,
          settling: null,
          zone: null,
          combine: null,
          blocked: false,
          projection: null,
          target: null,
        },
        null,
      );
    }
  };

  const finishDrop = (now = false) => {
    releasing.get()?.run();
    const own = inFlight.get();
    inFlight.set(null);
    const landed = session.get()?.el;
    if (landed !== undefined) {
      raise(landed, false);
      landed.style.removeProperty("--dnd-origin");
    }
    const overlay = overlayEl();
    const letGo = () => {
      own?.flight.cancel();
      own?.fade?.cancel();
      if (overlay === undefined) {
        return;
      }
      if (runtime().drag !== null || runtime().dropping !== null) {
        return;
      }
      for (const animation of overlay.getAnimations()) {
        animation.cancel();
      }
      if (overlay.isConnected && overlay.matches(":popover-open")) {
        overlay.hidePopover();
      }
      draw(overlay, null, "none");
    };
    const { dropping } = runtime();
    session.set(null);
    remember();
    if (now || overlay === undefined) {
      setRuntime({ dropping: null, leaving: null, crossfade: false });
      letGo();
      return;
    }
    setRuntime({ dropping: null, leaving: dropping, crossfade: false });
    const pending = {
      run: () => {
        if (releasing.get() !== pending) {
          return;
        }
        releasing.set(null);
        letGo();
        if (runtime().leaving === dropping) {
          setRuntime({ leaving: null });
        }
      },
    };
    releasing.set(pending);
    const release = () => {
      pending.run();
    };
    afterCommit(
      root(),
      () => {
        frame.read(() => {
          const item = dropping === null ? undefined : itemEl(dropping);
          const easing = (item?.getAnimations({ subtree: true }) ?? []).filter((one) => {
            return Number.isFinite(Number(one.effect?.getComputedTiming().endTime ?? Infinity));
          });
          if (easing.length === 0) {
            release();
            return;
          }
          const cap = new Promise((resolve) => {
            setTimeout(resolve, 400);
          });
          void Promise.race([Promise.allSettled(easing.map((one) => one.finished)), cap]).then(
            release,
          );
        });
      },
      ["data-dropping"],
    );
  };

  const start = (
    id: string,
    el: HTMLElement,
    activator: HTMLElement,
    point: DndPoint,
    sensor: "pointer" | "keyboard",
  ) => {
    const state = context.store.get();
    if (
      state.dnd.drag !== null ||
      settings().disabled === true ||
      options.canDrag?.(id) === false ||
      hostCall(() => options.beforeStart?.(id)) === false
    ) {
      return false;
    }
    if (state.dnd.dropping !== null) {
      finishDrop(true);
    }
    releasing.get()?.run();
    for (const animation of flights.get()) {
      animation.finish();
    }
    flights.set([]);
    scrollerKinds.set({ kinds: new Map() });
    const value = options.lists(state);
    const kind = isList(value, id) ? "container" : "item";
    const doc = el.ownerDocument;
    const container = kind === "item" ? containerOf(value, id) : undefined;
    const containerNode = container === undefined ? undefined : containerEl(container.id);
    const initialRect = boxOf(el);
    const first: DndSession = {
      el,
      activator,
      initialRect,
      origin: sensor === "keyboard" ? { x: initialRect.left, y: initialRect.top } : point,
      point: sensor === "keyboard" ? { x: initialRect.left, y: initialRect.top } : point,
      rects: new Map(),
      layout: initialRect,
      containerRect:
        containerNode === undefined
          ? fromDomRect((el.parentElement ?? el).getBoundingClientRect())
          : boxOf(containerNode),
      holder: containerNode ?? el.parentElement,
      stale: false,
      last: null,
      moved: false,
      intent: NO_INTENT,
      scrollers: [],
      scrolledOver: null,
      reach: new Map(),
      scrolled: new Map(),
      members: new Map(),
      overlayRect: overlayOn() ? initialRect : null,
      from: value,
    };
    const holderEl = el.parentElement;
    const onScreen = holderEl?.getBoundingClientRect().width ?? 0;
    const own = holderEl?.offsetWidth ?? 0;
    zoom.set(onScreen > 0 && own > 0 && Math.abs(onScreen - own) > 1 ? onScreen / own : 1);
    session.set(measure(first));
    if (!overlayOn()) {
      raise(el, true);
    }
    const grab =
      sensor === "pointer"
        ? `${((point.x - initialRect.left) / initialRect.width) * 100}% ${((point.y - initialRect.top) / initialRect.height) * 100}%`
        : "50% 50%";
    (overlayOn() ? root() : el)?.style.setProperty("--dnd-origin", grab);
    doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
    watchSizes();
    const { draft: makeDraft } = options;
    const drafted =
      kind === "item" && makeDraft !== undefined
        ? (hostCall(() => makeDraft(value, id)) ?? value)
        : value;
    const asked = kind === "item" ? hostCall(() => options.group?.(id)) : undefined;
    const group =
      asked !== undefined && asked.length > 1 && asked.includes(id)
        ? inListOrder(value, asked)
        : undefined;
    const items = group === undefined ? drafted : withoutGroup(drafted, group, id);
    seen.set({ lists: value });
    setRuntime(
      {
        drag: { active: id, kind, sensor, items, group },
        landing: null,
        pressed: null,
        blocked: false,
        projection: null,
        target: null,
      },
      id,
    );
    if (!sameLists(items, value)) {
      remeasureAfterCommit(session.get()?.rects);
    }
    const overlay = overlayEl();
    if (overlay !== undefined) {
      placeOverlay(overlay);
    }
    const { position, total, container: name } = placeOf(id, value);
    announce(
      options
        .messages()
        .picked(
          group === undefined
            ? label(id)
            : (options.messages().group?.(label(id), count(group.length, settings().locale)) ??
                label(id)),
          position,
          total,
          name,
        ),
    );
    emit("onDragStart", { active: id, over: id, sensor });
    return true;
  };

  const end = (canceled: boolean, reason?: DndReason) => {
    const current = session.get();
    const state = context.store.get();
    const draft = state.dnd.drag;
    if (draft !== null && current === null) {
      stopInput();
      teardown();
      return;
    }
    if (current === null || draft === null) {
      return;
    }
    stopInput();
    const check = settings().cancelDrop;
    const veto =
      canceled || check === undefined
        ? false
        : (hostCall(() =>
            check({
              active: draft.active,
              over: state.dndOver,
              sensor: draft.sensor,
              delta: {
                x: current.point.x - current.origin.x,
                y: current.point.y - current.origin.y,
              },
            }),
          ) ?? true);
    if (veto instanceof Promise) {
      setRuntime({ settling: draft.active });
      const wait = async () => {
        let back = true;
        try {
          back = await veto;
        } catch (cause) {
          reportError(
            new Error("Drag and drop: cancelDrop failed, so the item went back.", { cause }),
          );
        }
        if (session.get() === current && runtime().settling === draft.active) {
          settleDrop(back, reason);
        }
      };
      void wait();
      return;
    }
    settleDrop(canceled || veto, reason);
  };

  const settleDrop = (canceled: boolean, reason?: DndReason) => {
    const current = session.get();
    const state = context.store.get();
    const draft = state.dnd.drag;
    if (current === null || draft === null) {
      return;
    }
    const now = options.lists(state);
    if (draft.kind === "item" && current.from !== now && !sameLists(current.from, now)) {
      if (!isFree(draft) && containerOf(now, draft.active) === undefined) {
        session.set({ ...current, from: now });
        settleDrop(true, reason);
        return;
      }
      const merged = reconcileDraft(draft.items, now, draft.active);
      session.set({ ...current, from: now });
      setRuntime({
        drag: {
          ...draft,
          items:
            draft.group === undefined ? merged : withoutGroup(merged, draft.group, draft.active),
        },
      });
      settleDrop(canceled, reason);
      return;
    }
    const { zone, combine } = state.dnd;
    if (combine !== null) {
      dropElsewhere(current, draft, canceled, combine, () => {
        options.merge?.({
          active: draft.active,
          target: combine,
          sensor: draft.sensor,
          group: draft.group,
        });
      });
      return;
    }
    if (zone !== null || isFree(draft)) {
      dropOnZone(current, draft, canceled || state.dnd.blocked, zone);
      return;
    }
    if (state.dnd.blocked && options.layout === undefined && !canceled) {
      const why = state.dnd.refusal;
      settleDrop(true, reason);
      if (why !== null) {
        announce(why);
      }
      return;
    }
    const over = state.dndOver;
    const { projection } = state.dnd;
    const landing = indicatorOn()
      ? indicatedPlace(current, draft, over)
      : settle(draft, over, swaps(draft));
    const value = options.lists(state);
    const overlay = overlayOn() ? overlayEl() : undefined;
    const from = collisionRectOf(current);
    const before = visualRects(current);
    const info = { active: draft.active, over, sensor: draft.sensor };
    const timing = dropTiming();
    const home = draft.kind === "container" ? "" : (containerOf(value, draft.active)?.id ?? "");
    const { target } = state.dnd;
    const { group } = draft;
    const lands =
      group === undefined ? landing.lists : withGroup(landing.lists, group, draft.active);
    const moved = !sameLists(lands, value) || projection !== null || target !== null;
    const fits =
      options.layout === undefined ? allowed(draft, landing, projection) : !state.dnd.blocked;
    let taken = true;
    if (!canceled && moved && !fits) {
      taken = false;
    }
    if (!canceled && moved && fits) {
      lastDrop.set({ lists: lands });
      const details: DndCommit = {
        reason: reason ?? (draft.sensor === "keyboard" ? "keyboard" : "drag"),
        active: draft.active,
        kind: draft.kind,
        from: home,
        to: landing.list,
        index: landing.index,
        projection,
        target: target?.data ?? null,
        group,
      };
      taken = hostCall(() => options.commit([...lands], details)) === true;
      if (taken) {
        recordMove(value, lands, draft.active);
      }
    }
    const pendingLists =
      !canceled && moved && taken && !sameLists(options.lists(context.store.get()), lands)
        ? lands
        : null;
    setRuntime(
      {
        drag: null,
        settling: null,
        blocked: false,
        projection: null,
        target: null,
        dropping: timing === null ? null : draft.active,
        landing: pendingLists,
      },
      null,
    );
    if (pendingLists !== null) {
      clearTimeout(landingTimer.get()?.id);
      landingTimer.set({
        id: setTimeout(() => {
          if (runtime().landing === pendingLists && !sameLists(committed(), pendingLists)) {
            setRuntime({ landing: null });
          }
        }, LANDING_WAIT),
      });
    }
    const settled = !canceled && moved && taken ? lands : options.lists(context.store.get());
    if (canceled || !taken) {
      announce(options.messages().canceled(label(draft.active)));
      emit("onDragCancel", info);
    } else {
      const { position, total, container } = placeOf(draft.active, settled);
      announce(options.messages().dropped(label(draft.active), position, total, container));
      emit("onDragEnd", info);
    }
    fly(current, draft, overlay, from, before, timing);
  };

  const layoutAttrs = options.layout === undefined ? undefined : ["style"];
  const fly = (
    current: DndSession,
    draft: DndDraft,
    overlay: HTMLElement | undefined,
    letGoAt: DndRect,
    before: ReadonlyMap<string, DndRect>,
    timing: DndTiming | null,
  ) => {
    afterCommit(
      root(),
      () => {
        if (runtime().drag !== null) {
          raise(current.el, false);
          return;
        }
        const easing = overlay ?? (current.el.isConnected ? current.el : undefined);
        const lag = { x: 0, y: 0 };
        if (draft.sensor === "keyboard" && easing !== undefined) {
          const live = parseTranslate(getComputedStyle(easing).translate);
          const target = drawnOffset(easing);
          const unit = overlay === undefined ? zoom.get() : 1;
          lag.x = (live.x - target.x) * unit;
          lag.y = (live.y - target.y) * unit;
        }
        const from = translateRect(letGoAt, lag);
        const scales = new Map<HTMLElement, string>();
        for (const part of glideParts(draft)) {
          const { scale } = part.el.style;
          if (scale !== "" && scale !== "none" && scale !== "1" && scale !== "1 1") {
            scales.set(part.el, scale);
          }
        }
        clearAll();
        const landed = relocate(current, draft.active);
        const gone = !landed.el.isConnected;
        const layout = gone ? rectOf(0, 0, 0, 0) : boxOf(landed.el);
        const [scroller] = gone || overlay === undefined ? [] : scrollableAncestors(landed.el);
        const view =
          scroller === undefined || scroller === scroller.ownerDocument.scrollingElement
            ? windowRect(landed.el.ownerDocument.defaultView)
            : fromDomRect(scroller.getBoundingClientRect());
        const hidden =
          overlay !== undefined &&
          !gone &&
          (layout.bottom <= view.top ||
            layout.top >= view.bottom ||
            layout.right <= view.left ||
            layout.left >= view.right);
        const aim = hidden
          ? rectOf(
              Math.min(Math.max(layout.left, view.left), view.right - layout.width),
              Math.min(Math.max(layout.top, view.top), view.bottom - layout.height),
              layout.width,
              layout.height,
            )
          : layout;
        const fades =
          !gone &&
          overlay !== undefined &&
          (hidden ||
            Math.abs(overlay.offsetWidth - layout.width) > 3 ||
            Math.abs(overlay.offsetHeight - layout.height) > 3);
        const glides: Animation[] = [];
        const sort = sortTiming();
        const shifts: (readonly [el: HTMLElement, dx: number, dy: number])[] = [];
        const appear: HTMLElement[] = [];
        for (const part of glideParts(draft)) {
          const was = before.get(part.key);
          const flies = overlay === undefined && part.el === landed.el;
          if (flies || was === undefined || sort === null) {
            continue;
          }
          if (was.width === 0 && was.height === 0) {
            appear.push(part.el);
            continue;
          }
          const now = boxOf(part.el);
          shifts.push([part.el, was.left - now.left, was.top - now.top]);
        }
        for (const el of appear) {
          if (sort !== null) {
            glides.push(
              el.animate([{ opacity: 0 }, { opacity: 1 }], {
                duration: sort.duration,
                easing: sort.easing,
              }),
            );
          }
        }
        for (const [el, dx, dy] of shifts) {
          const scale = scales.get(el);
          if (sort !== null && (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5 || scale !== undefined)) {
            glides.push(
              el.animate(
                [
                  {
                    translate: `${dx / zoom.get()}px ${dy / zoom.get()}px`,
                    scale: scale ?? "1",
                  },
                  { translate: "0px 0px", scale: "1" },
                ],
                { duration: sort.duration, easing: sort.easing },
              ),
            );
          }
        }
        flights.set(glides);
        if (gone) {
          finishDrop();
          if (draft.sensor === "keyboard") {
            focusAfterRemoval(draft.active, current.from);
          }
          return;
        }
        session.set(landed);
        const focusTo = hostCall(() => options.focusAfterDrop?.(draft.active)) ?? landed.activator;
        if (draft.sensor === "keyboard" && focusTo.isConnected) {
          focusTo.focus({ preventScroll: true });
        }
        if (timing === null) {
          finishDrop();
          return;
        }
        const flier = overlay ?? landed.el;
        const placed = current.overlayRect ?? current.initialRect;
        const flightStart =
          overlay === undefined
            ? { x: from.left - layout.left, y: from.top - layout.top }
            : { x: from.left - current.initialRect.left, y: from.top - current.initialRect.top };
        const land =
          overlay === undefined
            ? { x: 0, y: 0 }
            : { x: aim.left - placed.left, y: aim.top - placed.top };
        const inPlace = Math.hypot(flightStart.x - land.x, flightStart.y - land.y) < 0.5;
        if (overlay === undefined) {
          clearDrawn(flier);
        } else if (!inPlace) {
          draw(flier, null, "none");
        }
        const fade = () =>
          flier.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: timing.duration,
            easing: "cubic-bezier(0.4, 0, 1, 1)",
            fill: "forwards",
          });
        if (inPlace && !fades) {
          finishDrop();
          return;
        }
        const unit = overlay === undefined ? zoom.get() : 1;
        const startAt = { x: flightStart.x / unit, y: flightStart.y / unit };
        const landAt = { x: land.x / unit, y: land.y / unit };
        const flight = inPlace
          ? fade()
          : flier.animate(
              settings().dropKeyframes?.({ from: startAt, to: landAt }) ?? [
                { translate: `${startAt.x}px ${startAt.y}px` },
                { translate: `${landAt.x}px ${landAt.y}px` },
              ],
              { duration: timing.duration, easing: timing.easing, fill: "forwards" },
            );
        const fading = fades && !inPlace ? fade() : undefined;
        if (fades) {
          setRuntime({ crossfade: true });
        }
        inFlight.set(fading === undefined ? { flight } : { flight, fade: fading });
        flight.finished.then(
          () => {
            if (runtime().dropping === draft.active) {
              finishDrop();
            }
            return undefined;
          },
          () => {
            if (runtime().dropping === draft.active) {
              finishDrop();
            }
            return undefined;
          },
        );
      },
      layoutAttrs,
    );
  };

  const dropOnZone = (current: DndSession, draft: DndDraft, back: boolean, zone: string | null) => {
    const from = collisionRectOf(current);
    const delta = {
      x: from.left - current.initialRect.left,
      y: from.top - current.initialRect.top,
    };
    dropElsewhere(current, draft, back, zone, () => {
      options.drop?.({
        active: draft.active,
        zone,
        delta,
        sensor: draft.sensor,
        data: options.dataOf?.(draft.active),
        zoneData: zone === null ? undefined : options.dataOf?.(zone),
        group: draft.group,
      });
    });
  };

  const dropElsewhere = (
    current: DndSession,
    draft: DndDraft,
    back: boolean,
    zone: string | null,
    deliver: () => void,
  ) => {
    const overlay = overlayOn() ? overlayEl() : undefined;
    const from = collisionRectOf(current);
    const before = visualRects(current);
    const timing = dropTiming();
    const delta = {
      x: from.left - current.initialRect.left,
      y: from.top - current.initialRect.top,
    };
    const combined = runtime().combine;
    if (!back) {
      hostCall(deliver);
    }
    setRuntime(
      {
        drag: null,
        zone: null,
        combine: null,
        settling: null,
        blocked: false,
        projection: null,
        target: null,
        dropping: timing === null ? null : draft.active,
      },
      null,
    );
    const info = { active: draft.active, over: zone, sensor: draft.sensor, delta };
    const words = options.messages();
    if (back) {
      announce(words.canceled(label(draft.active)));
      emit("onDragCancel", info);
    } else {
      announce(
        combined !== null
          ? (words.combined?.(label(draft.active), label(combined)) ?? "")
          : zone === null
            ? (words.droppedFree?.(label(draft.active)) ?? "")
            : (words.droppedZone?.(label(draft.active), label(zone)) ?? ""),
      );
      emit("onDragEnd", info);
    }
    fly(current, draft, overlay, from, before, timing);
  };

  const onAway = (event: Event) => {
    if (
      event.type === "resize" ||
      (event.target instanceof Document && event.target.visibilityState === "hidden")
    ) {
      end(true);
    }
  };

  const watchPage = (doc: Document) => {
    const view = doc.defaultView;
    doc.getSelection()?.removeAllRanges();
    frame.render(() => {
      frame.render(() => {
        if (runtime().drag?.sensor === "pointer" && input.get() !== null) {
          markPage(doc, true);
        }
      });
    });
    view?.addEventListener("resize", onAway);
    doc.addEventListener("visibilitychange", onAway);
  };

  const unwatchPage = (doc: Document) => {
    markPage(doc, false);
    doc.defaultView?.removeEventListener("resize", onAway);
    doc.removeEventListener("visibilitychange", onAway);
  };

  const pointerDown = (
    event: PointerEvent,
    id: string,
    el: HTMLElement,
    activator: HTMLElement,
  ) => {
    const holder = root();
    if (
      holder === undefined ||
      input.get() !== null ||
      event.button !== 0 ||
      !event.isPrimary ||
      runtime().drag !== null ||
      settings().disabled === true ||
      options.canDrag?.(id) === false
    ) {
      return;
    }
    const {
      distance: feelDistance,
      holdDelay: feelDelay,
      holdTolerance: feelTolerance,
      handleAtOnce,
    } = feel();
    const handle = activator !== el;
    const { activation, activationFor } = settings();
    const asked = activationFor?.({ pointerType: event.pointerType, handle }) ?? activation;
    const touch = event.pointerType === "touch";
    const atOnce =
      touch ||
      (asked?.distance === undefined && handle && handleAtOnce && event.pointerType === "mouse");
    const distance = atOnce ? 0 : (asked?.distance ?? settings().distance ?? feelDistance);
    const holdDelay = touch ? 0 : (asked?.delay ?? feelDelay);
    const holdTolerance = asked?.tolerance ?? feelTolerance;
    const doc = holder.ownerDocument;
    const origin = { x: event.clientX, y: event.clientY };
    const pending = createAtom(true);
    const waiting = new AbortController();
    const stopWaiting = () => {
      waiting.abort();
    };
    const begin = () => {
      if (!pending.get()) {
        return true;
      }
      pending.set(false);
      if (!start(id, el, activator, origin, "pointer")) {
        return false;
      }
      const view = doc.defaultView;
      if (
        event.pointerType === "touch" &&
        settings().haptics !== false &&
        view !== null &&
        "vibrate" in view.navigator
      ) {
        view.navigator.vibrate(8);
      }
      if (!holder.hasPointerCapture(event.pointerId)) {
        try {
          holder.setPointerCapture(event.pointerId);
        } catch (cause) {
          reportError(
            new Error("Drag and drop: the pointer left before the drag began.", { cause }),
          );
        }
      }
      watchPage(doc);
      return true;
    };
    if (distance === 0 && (holdDelay === 0 || atOnce) && !begin()) {
      return;
    }
    const waits = pending.get();
    if (waits && overlayOn()) {
      setRuntime({ pressed: id });
    }
    const held =
      waits && holdDelay > 0
        ? setTimeout(() => {
            if (!pending.get()) {
              return;
            }
            stopWaiting();
            if (begin()) {
              follow();
              step();
            } else {
              letGoOfPress();
            }
          }, holdDelay)
        : undefined;
    const handlers: BindDragOptions = {
      threshold: 0,
      cancelOnEscape: true,
      onMove: ({ x, y }) => {
        const current = session.get();
        if (current === null) {
          return;
        }
        const point = { x, y };
        session.set({
          ...current,
          point,
          intent: nextIntent(current.intent, current.point, point),
        });
        step();
      },
      onEnd: (_event, canceled) => {
        clearTimeout(held);
        pending.set(false);
        if (runtime().drag === null) {
          letGoOfPress();
          return;
        }
        swallowClick(doc);
        end(canceled);
      },
    };
    const bound = createAtom<Readonly<{ stop: () => void }> | null>(null);
    const follow = () => {
      bound.set({ stop: bindDrag(holder, event, handlers) });
    };
    if (pending.get()) {
      const { signal } = waiting;
      doc.addEventListener(
        "pointermove",
        (move) => {
          if (move.pointerId !== event.pointerId) {
            return;
          }
          const moved = Math.hypot(move.clientX - origin.x, move.clientY - origin.y);
          if (moved > holdTolerance) {
            clearTimeout(held);
          }
          if (distance === 0) {
            if (moved > holdTolerance) {
              pending.set(false);
              stopWaiting();
              letGoOfPress();
            }
            return;
          }
          if (moved <= distance) {
            return;
          }
          clearTimeout(held);
          stopWaiting();
          if (!begin()) {
            letGoOfPress();
            return;
          }
          follow();
          const begun = session.get();
          if (begun !== null) {
            session.set({ ...begun, point: { x: move.clientX, y: move.clientY } });
            step();
          }
        },
        { signal, capture: true },
      );
      const lift = (up: PointerEvent) => {
        if (up.pointerId === event.pointerId) {
          stopWaiting();
          letGoOfPress();
        }
      };
      doc.addEventListener("pointerup", lift, { signal, capture: true });
      doc.addEventListener("pointercancel", lift, { signal, capture: true });
    } else {
      follow();
    }
    doc.addEventListener("dragstart", preventDefault, { capture: true });
    doc.addEventListener("contextmenu", preventDefault, { capture: true });
    doc.addEventListener("selectstart", preventDefault, { capture: true });
    input.set({
      stop: () => {
        clearTimeout(held);
        stopWaiting();
        bound.get()?.stop();
        unwatchPage(doc);
        doc.removeEventListener("dragstart", preventDefault, { capture: true });
        doc.removeEventListener("contextmenu", preventDefault, { capture: true });
        doc.removeEventListener("selectstart", preventDefault, { capture: true });
      },
    });
  };

  const edgeTarget = (current: DndSession, draft: DndDraft, key: "Home" | "End") => {
    const list =
      draft.kind === "container"
        ? draft.items.map((container) => container.id)
        : containerOf(draft.items, draft.active)?.items;
    const id = key === "Home" ? list?.[0] : list?.at(-1);
    const rect = id === undefined ? undefined : current.rects.get(id);
    if (rect === undefined) {
      return undefined;
    }
    return travelEdge(collisionRectOf(current), rect);
  };

  const keyDuring = (event: KeyboardEvent) => {
    const draft = runtime().drag;
    const current = session.get();
    if (draft === null || current === null) {
      return;
    }
    if (event.key === " " || event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      if (!event.repeat) {
        end(false);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      end(true);
      return;
    }
    const rect = collisionRectOf(current);
    let target = hostCall(() =>
      options.keyboardTarget?.({
        key: event.key,
        active: draft.active,
        rect,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
      }),
    );
    if (target !== undefined) {
      event.preventDefault();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      target = edgeTarget(current, draft, event.key);
    } else if (isArrow(event.key) && isFree(draft)) {
      event.preventDefault();
      const unit = FREE_KEY_STEP[event.key];
      const size = (settings().keyStep ?? 25) / 25;
      target = { x: current.point.x + unit.x * size, y: current.point.y + unit.y * size };
    } else if (isArrow(event.key)) {
      event.preventDefault();
      target = keyboardStep({
        arrow: event.key,
        active: draft.active,
        collisionRect: collisionRectOf(current),
        droppables: droppablesFor(current, draft),
        over: context.store.get().dndOver,
        items: asRecord(draft.items),
        mode: settings().collision === "board" ? "board" : "list",
      });
      if (target === undefined) {
        const arrow = event.key;
        const offset = hostCall(() => options.keyboardOffset?.(arrow));
        target =
          offset === undefined
            ? undefined
            : { x: current.point.x + offset.x, y: current.point.y + offset.y };
      }
    } else {
      return;
    }
    if (target === undefined) {
      return;
    }
    session.set({ ...current, point: target });
    step();
    afterCommit(root(), keepInView);
  };

  const keepInView = () => {
    const after = session.get();
    if (after === null || runtime().drag === null) {
      return;
    }
    const shownRect = collisionRectOf(after);
    const [scroller] = scrollableAncestors(after.el);
    if (scroller !== undefined && scroller !== scroller.ownerDocument.scrollingElement) {
      const box = scroller.getBoundingClientRect();
      const dy =
        shownRect.height > box.height
          ? 0
          : shownRect.top < box.top
            ? shownRect.top - box.top
            : shownRect.bottom > box.bottom
              ? shownRect.bottom - box.bottom
              : 0;
      const dx =
        shownRect.width > box.width
          ? 0
          : shownRect.left < box.left
            ? shownRect.left - box.left
            : shownRect.right > box.right
              ? shownRect.right - box.right
              : 0;
      if (dx !== 0 || dy !== 0) {
        const was = { x: scroller.scrollLeft, y: scroller.scrollTop };
        scroller.scrollBy({ left: dx, top: dy, behavior: "instant" });
        const shifted = { x: scroller.scrollLeft - was.x, y: scroller.scrollTop - was.y };
        const moved = session.get();
        if (moved !== null && (shifted.x !== 0 || shifted.y !== 0)) {
          session.set({
            ...moved,
            point: { x: moved.point.x - shifted.x, y: moved.point.y - shifted.y },
            stale: true,
          });
          step();
        }
      }
    }
  };

  const keyDown = (event: KeyboardEvent, id: string, el: HTMLElement, activator: HTMLElement) => {
    if (
      event.defaultPrevented ||
      runtime().drag !== null ||
      (event.key !== " " && event.key !== "Enter") ||
      event.repeat
    ) {
      return;
    }
    event.preventDefault();
    const [holder] = scrollableAncestors(el);
    const across = holder !== undefined && el.offsetWidth > holder.clientWidth;
    const left = holder?.scrollLeft ?? 0;
    el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    if (across && holder.scrollLeft !== left) {
      holder.scrollLeft = left;
    }
    if (!start(id, el, activator, { x: 0, y: 0 }, "keyboard")) {
      return;
    }
    const view = el.ownerDocument.defaultView;
    view?.addEventListener("keydown", keyDuring, { capture: true });
    input.set({
      stop: () => {
        view?.removeEventListener("keydown", keyDuring, { capture: true });
      },
    });
    const current = session.get();
    if (current !== null) {
      drawSort(current);
    }
  };

  const handled = (id: string) => {
    return Object.hasOwn(runtime().handles, id);
  };

  const ownerOf = (handle: HTMLElement, id: string) => {
    const owner = elOf(id);
    return owner !== undefined && owner.contains(handle) ? owner : undefined;
  };

  const handOver = (event: PointerEvent) => {
    if (event.isTrusted) {
      end(true);
    }
  };
  const driver: DndDriver = {
    pickUp(at, id) {
      const el = elOf(id);
      if (el === undefined || runtime().drag !== null || !start(id, el, el, at, "pointer")) {
        return false;
      }
      const doc = el.ownerDocument;
      doc.addEventListener("pointerdown", handOver, { capture: true });
      input.set({
        stop: () => {
          doc.removeEventListener("pointerdown", handOver, { capture: true });
        },
      });
      return true;
    },
    carry(at) {
      const current = session.get();
      if (current !== null) {
        session.set({
          ...current,
          point: at,
          intent: nextIntent(current.intent, current.point, at),
        });
        step();
      }
    },
    drop() {
      end(false);
    },
    putBack() {
      end(true);
    },
  };

  const onStore = () => {
    const before = idle.get();
    const lists = committed();
    if (before?.lists !== lists) {
      idle.set({ lists });
    }
    const { landing } = runtime();
    if (landing !== null && before?.lists !== lists && !sameLists(landing, lists)) {
      setRuntime({ landing: null });
    }
    if (runtime().drag === null) {
      const changed = before !== null && before.lists !== lists && !sameLists(before.lists, lists);
      const arrival = changed && sameLists(lastDrop.get()?.lists ?? [], lists);
      if (changed) {
        lastDrop.set(null);
      }
      if (settings().glide === true && runtime().dropping === null && changed && !arrival) {
        glideChange();
      }
      return;
    }
    const last = seen.get();
    const draft = runtime().drag;
    const now = committed();
    if (last === null || draft === null || last.lists === now) {
      return;
    }
    seen.set({ lists: now });
    if (sameLists(last.lists, now)) {
      return;
    }
    const exists =
      draft.kind === "container" ? isList(now, draft.active) : containerOf(now, draft.active);
    if (!isFree(draft) && (exists === false || exists === undefined)) {
      end(true);
      return;
    }
    const { draft: makeDraft } = options;
    const base =
      draft.kind === "item" && makeDraft !== undefined
        ? (hostCall(() => makeDraft(now, draft.active)) ?? now)
        : now;
    const items =
      draft.kind === "container"
        ? reconcileOrder(draft.items, now, draft.active)
        : draft.group === undefined
          ? reconcileDraft(draft.items, base, draft.active)
          : withoutGroup(
              reconcileDraft(draft.items, base, draft.active),
              draft.group,
              draft.active,
            );
    setRuntime({ drag: { ...draft, items } });
    const kept = session.get();
    if (kept !== null) {
      session.set({ ...kept, from: now });
    }
    remeasureAfterCommit(kept?.rects);
  };

  const remeasureAfterCommit = (was: ReadonlyMap<string, DndRect> | undefined) => {
    afterCommit(root(), () => {
      const next = session.get();
      if (next === null) {
        return;
      }
      const measured = measure(next);
      session.set(measured);
      step();
      drawSort(session.get() ?? measured);
      if (was !== undefined) {
        liveShift(was, measured);
      }
    });
  };

  const liveShift = (was: ReadonlyMap<string, DndRect>, current: DndSession) => {
    const timing = sortTiming();
    if (timing === null) {
      return;
    }
    const scale = zoom.get();
    for (const part of elements(context, slots.item)) {
      const now = current.rects.get(part.key);
      if (part.el === current.el || now === undefined) {
        continue;
      }
      const then = was.get(part.key);
      if (then === undefined) {
        part.el.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: timing.duration,
          easing: timing.easing,
        });
        continue;
      }
      const dx = then.left - now.left;
      const dy = then.top - now.top;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
        part.el.animate(
          [{ translate: `${dx / scale}px ${dy / scale}px` }, { translate: "0px 0px" }],
          { duration: timing.duration, easing: timing.easing, composite: "add" },
        );
      }
    }
  };
  const glideChange = () => {
    const timing = sortTiming();
    const was = rest.get();
    if (timing === null || was === null) {
      remember();
      return;
    }
    afterCommit(root(), () => {
      const holder = root();
      if (holder === undefined) {
        return;
      }
      const scale = zoom.get();
      const left = new Map<Element, DndPoint>();
      for (const glide of flights.get()) {
        const target = glide.effect instanceof KeyframeEffect ? glide.effect.target : null;
        if (target !== null && glide.playState === "running") {
          const offset = parseTranslate(getComputedStyle(target).translate);
          left.set(target, { x: offset.x * scale, y: offset.y * scale });
        }
      }
      for (const glide of flights.get()) {
        glide.cancel();
      }
      const box = holder.getBoundingClientRect();
      const shifts: (readonly [el: HTMLElement, dx: number, dy: number])[] = [];
      const places = new Map<string, DndPoint>();
      for (const part of elements(context, slots.item)) {
        const now = part.el.getBoundingClientRect();
        const at = { x: now.left - box.left, y: now.top - box.top };
        places.set(part.key, at);
        const from = was.get(part.key);
        if (from === undefined) {
          continue;
        }
        const lag = left.get(part.el) ?? { x: 0, y: 0 };
        shifts.push([part.el, from.x + lag.x - at.x, from.y + lag.y - at.y]);
      }
      rest.set(places);
      const running: Animation[] = [];
      for (const [el, dx, dy] of shifts) {
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          running.push(
            el.animate(
              [{ translate: `${dx / scale}px ${dy / scale}px` }, { translate: "0px 0px" }],
              { duration: timing.duration, easing: timing.easing },
            ),
          );
        }
      }
      flights.set(running);
    });
  };

  const remember = () => {
    if (settings().glide !== true) {
      return;
    }
    frame.read(() => {
      const box = root()?.getBoundingClientRect();
      if (box === undefined || runtime().drag !== null) {
        return;
      }
      const places = new Map<string, DndPoint>();
      const scale = zoom.get();
      for (const part of elements(context, slots.item)) {
        const rect = part.el.getBoundingClientRect();
        const gliding = part.el.getAnimations().length > 0;
        const offset = gliding ? parseTranslate(getComputedStyle(part.el).translate) : null;
        places.set(part.key, {
          x: rect.left - box.left - (offset?.x ?? 0) * scale,
          y: rect.top - box.top - (offset?.y ?? 0) * scale,
        });
      }
      rest.set(places);
    });
  };

  idle.set({ lists: committed() });
  const recordMove = (
    before: readonly DndContainer[],
    after: readonly DndContainer[],
    active: string,
  ) => {
    if (!sameLists(latest.get().lists, before)) {
      moves.reset({ lists: before, active: "" });
    }
    const entry = { lists: after, active };
    moves.record(entry);
    latest.set(entry);
  };

  const travel = (way: "undo" | "redo") => {
    const from = latest.get();
    if (runtime().drag !== null || !sameLists(committed(), from.lists)) {
      return false;
    }
    const next = way === "undo" ? moves.undo() : moves.redo();
    if (next === undefined) {
      return false;
    }
    const named = way === "undo" ? from.active : next.active;
    const done =
      hostCall(() =>
        options.commit([...next.lists], {
          reason: "undo",
          active: named,
          kind: "item",
          from: "",
          to: "",
          index: -1,
          projection: null,
          target: null,
        }),
      ) === true;
    if (done) {
      latest.set(next);
      const words = options.messages();
      announce(
        (way === "undo" ? words.undone?.(label(named)) : words.redone?.(label(named))) ?? "",
      );
    } else if (way === "undo") {
      moves.redo();
    } else {
      moves.undo();
    }
    return done;
  };

  const filePlace = (x: number, y: number): DndFiles | null => {
    const inside = (el: Element) => {
      const box = el.getBoundingClientRect();
      return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    };
    if (slots.zone !== undefined) {
      for (const part of elements(context, slots.zone)) {
        if (inside(part.el)) {
          return { files: [], zone: part.key, list: null, index: -1 };
        }
      }
    }
    for (const list of committed()) {
      const el = containerEl(list.id);
      if (el === undefined || !inside(el)) {
        continue;
      }
      const row = strategyOf(list.id) === SORTING_STRATEGIES.horizontal;
      const boxes = list.items.map((id) => itemEl(id)?.getBoundingClientRect());
      const [head] = boxes;
      const tail = boxes.at(-1);
      const leftward = row && head !== undefined && tail !== undefined && tail.left < head.left;
      const index = boxes.filter((box) => {
        if (box === undefined) {
          return false;
        }
        const center = row ? box.left + box.width / 2 : box.top + box.height / 2;
        return leftward ? center > x : center < (row ? x : y);
      }).length;
      return { files: [], zone: null, list: list.id, index };
    }
    return null;
  };

  const markFiles = (place: DndFiles | null) => {
    if (slots.zone !== undefined) {
      for (const part of elements(context, slots.zone)) {
        part.el.toggleAttribute("data-file-over", part.key === place?.zone);
      }
    }
    const line = slots.indicator === undefined ? null : context.element(slots.indicator);
    if (line === null || line === undefined) {
      return;
    }
    const list =
      place?.list === null || place === null
        ? undefined
        : committed().find((one) => one.id === place.list);
    if (list === undefined || place === null) {
      line.toggleAttribute("data-active", false);
      return;
    }
    const before = list.items[place.index - 1];
    const after = list.items[place.index];
    const beforeBox = before === undefined ? undefined : itemEl(before)?.getBoundingClientRect();
    const afterBox = after === undefined ? undefined : itemEl(after)?.getBoundingClientRect();
    const edge = beforeBox ?? afterBox ?? containerEl(list.id)?.getBoundingClientRect();
    if (edge === undefined) {
      return;
    }
    const y =
      beforeBox !== undefined && afterBox !== undefined
        ? (beforeBox.bottom + afterBox.top) / 2
        : beforeBox === undefined
          ? edge.top - 4
          : edge.bottom + 4;
    const { style } = line;
    style.position = "fixed";
    style.top = "0";
    style.left = "0";
    style.height = "";
    style.width = `${edge.width}px`;
    style.translate = `${edge.left}px ${y}px`;
    line.toggleAttribute("data-active", true);
  };

  const fileOver = (event: DragEvent) => {
    if (!carriesFiles(event) || options.takesFiles?.() === false) {
      return;
    }
    event.preventDefault();
    if (event.dataTransfer !== null) {
      event.dataTransfer.dropEffect = "copy";
    }
    markFiles(filePlace(event.clientX, event.clientY));
  };
  const bindFiles = () => {
    const holder = root();
    if (holder === undefined || options.files === undefined) {
      return () => undefined;
    }
    const leave = (event: DragEvent) => {
      if (event.relatedTarget instanceof Node && holder.contains(event.relatedTarget)) {
        return;
      }
      const box = holder.getBoundingClientRect();
      const inside =
        event.clientX > box.left &&
        event.clientX < box.right &&
        event.clientY > box.top &&
        event.clientY < box.bottom;
      if (event.relatedTarget instanceof Node || !inside) {
        markFiles(null);
      }
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event) || options.takesFiles?.() === false) {
        return;
      }
      event.preventDefault();
      const place = filePlace(event.clientX, event.clientY);
      markFiles(null);
      const files = [...(event.dataTransfer?.files ?? [])];
      if (place === null || files.length === 0) {
        return;
      }
      options.files?.({ ...place, files });
      const where = place.zone ?? place.list ?? "";
      announce(
        options.messages().filesDropped?.(count(files.length, settings().locale), label(where)) ??
          "",
      );
    };
    holder.addEventListener("dragover", fileOver);
    holder.addEventListener("dragleave", leave);
    holder.addEventListener("drop", drop);
    return () => {
      holder.removeEventListener("dragover", fileOver);
      holder.removeEventListener("dragleave", leave);
      holder.removeEventListener("drop", drop);
    };
  };

  const unsubscribe = context.store.subscribe(onStore);

  context.onDestroy(() => {
    unsubscribe();
    stopInput();
    teardown();
  });

  return {
    shown(state: State) {
      return state.dnd.drag?.items ?? state.dnd.landing ?? options.lists(state);
    },
    active(state: State) {
      return state.dnd.drag?.active ?? state.dnd.dropping ?? null;
    },
    dragging(state: State, id: string) {
      return state.dnd.drag?.active === id;
    },
    dropping(state: State, id: string) {
      return state.dnd.dropping === id;
    },
    keyboard(state: State) {
      return state.dnd.drag?.sensor === "keyboard";
    },
    blocked(state: State) {
      return state.dnd.blocked;
    },
    projection(state: State) {
      return state.dnd.projection;
    },
    handled,
    itemAttrs(
      state: State,
      id: string,
      props: Readonly<{
        label?: string;
        disabled?: boolean;
        aria?: boolean;
      }>,
    ) {
      const byHandle = Object.hasOwn(state.dnd.handles, id);
      const own = byHandle || props.aria === false;
      const dragging = state.dnd.drag?.active === id;
      return {
        "data-dnd-item": id,
        "data-dragging": dragging ? "" : undefined,
        "data-dropping": state.dnd.dropping === id && !state.dnd.crossfade ? "" : undefined,
        "data-blocked": dragging && state.dnd.blocked ? "" : undefined,
        "data-combine": state.dnd.combine === id ? "" : undefined,
        "data-settling": state.dnd.settling === id ? "" : undefined,
        "data-handled": byHandle ? "" : undefined,
        tabindex: own ? undefined : props.disabled === true ? "-1" : "0",
        "aria-roledescription": own
          ? undefined
          : (options.messages().roleDescription ?? "sortable"),
        "aria-describedby": own || props.disabled === true ? undefined : options.instructions(),
        "aria-disabled": own ? undefined : props.disabled === true ? "true" : undefined,
        "aria-pressed": own ? undefined : dragging ? "true" : undefined,
        "aria-label": own ? undefined : props.label,
      };
    },
    handleAttrs(state: State, id: string, props: Readonly<{ label?: string; disabled?: boolean }>) {
      const dragging = state.dnd.drag?.active === id;
      return {
        "data-dnd-handle": id,
        "data-dragging": dragging ? "" : undefined,
        "aria-roledescription": options.messages().roleDescription ?? "sortable",
        "aria-describedby": props.disabled === true ? undefined : options.instructions(),
        "aria-disabled": props.disabled === true ? "true" : undefined,
        "aria-pressed": dragging ? "true" : "false",
        "aria-label": props.label ?? options.messages().handle(label(id)),
      };
    },
    zoneAttrs(state: State, id: string) {
      const draft = state.dnd.drag;
      const over = draft !== null && state.dnd.zone === id;
      const takes = draft !== null && (options.accepts?.(id, draft.active) ?? true);
      return {
        "data-dnd-zone": id,
        "data-over": over ? "" : undefined,
        "data-accepts": draft !== null && takes ? "" : undefined,
        "data-refuses": draft !== null && !takes ? "" : undefined,
        "data-blocked": over && state.dnd.blocked ? "" : undefined,
      };
    },
    zoneOver(state: State, id: string) {
      return state.dnd.drag !== null && state.dnd.zone === id;
    },
    containerAttrs(state: State, id: string) {
      return {
        "data-dnd-container": id,
        "data-dragging": state.dnd.drag?.active === id ? "" : undefined,
        "data-dropping": state.dnd.dropping === id ? "" : undefined,
      };
    },
    containerLive(state: State, id: string) {
      const draft = state.dnd.drag;
      const over = state.dndOver;
      const inside =
        draft !== null &&
        draft.kind === "item" &&
        over !== null &&
        (over === id ||
          (draft.items
            .find((list) => {
              return list.id === id;
            })
            ?.items.includes(over) ??
            false));
      return { "data-over": inside ? "" : undefined };
    },
    rootLive(state: State) {
      return {
        "data-dragging": state.dnd.drag === null ? undefined : "",
        "data-drag-kind": state.dnd.drag?.kind,
        "data-keyboard-drag": state.dnd.drag?.sensor === "keyboard" ? "" : undefined,
      };
    },
    overlayPresent(state: State) {
      return (
        state.dnd.drag !== null ||
        state.dnd.dropping !== null ||
        state.dnd.leaving !== null ||
        state.dnd.pressed !== null
      );
    },
    overlayAttrs(state: State) {
      return {
        popover: "manual",
        "aria-hidden": "true",
        "data-dropping": state.dnd.dropping === null && state.dnd.leaving === null ? undefined : "",
        "data-blocked": state.dnd.blocked ? "" : undefined,
        "data-combine": state.dnd.combine === null ? undefined : "",
        "data-settling": state.dnd.settling === null ? undefined : "",
        "data-sensor": state.dnd.drag?.sensor,
      };
    },
    overlayActive(state: State) {
      return state.dnd.drag?.active ?? state.dnd.dropping ?? state.dnd.leaving ?? state.dnd.pressed;
    },
    refusal(state: State) {
      return state.dnd.refusal;
    },
    overlayCount(state: State) {
      return state.dnd.drag?.group?.length ?? 1;
    },
    bindRoot() {
      const unfiles = bindFiles();
      remember();
      const resized = createSizeObserver(remember);
      const holder = root();
      if (holder !== undefined && settings().glide === true) {
        resized.observe(holder);
      }
      const scrolled = new AbortController();
      if (holder !== undefined && settings().glide === true) {
        holder.addEventListener("scroll", remember, {
          capture: true,
          passive: true,
          signal: scrolled.signal,
        });
      }
      return () => {
        unfiles();
        scrolled.abort();
        resized.disconnect();
        stopInput();
        teardown();
      };
    },
    bindItem(
      el: HTMLElement,
      id: () => string,
      disabled: () => boolean = () => false,
      ignore: (event: PointerEvent) => boolean = () => false,
    ) {
      const own = (event: PointerEvent) => {
        return (
          disabled() ||
          ignore(event) ||
          handled(id()) ||
          (settings().preventActivation ?? onControl)(event.target, el)
        );
      };
      const press = (event: PointerEvent) => {
        if (event.pointerType !== "touch" && !own(event)) {
          pointerDown(event, id(), el, el);
        }
      };
      el.addEventListener("pointerdown", press);
      const unhold = bindTouchDrag(el, {
        start: (event) => {
          pointerDown(event, id(), el, el);
        },
        ignore: own,
        dragging: () => {
          return runtime().drag?.sensor === "pointer";
        },
      });
      return () => {
        el.removeEventListener("pointerdown", press);
        unhold();
      };
    },
    bindHandle(
      el: HTMLElement,
      id: () => string,
      disabled: () => boolean = () => false,
      exclusive = true,
    ) {
      const press = (event: PointerEvent) => {
        const owner = ownerOf(el, id());
        if (owner !== undefined && !disabled()) {
          pointerDown(event, id(), owner, el);
        }
      };
      el.addEventListener("pointerdown", press);
      if (!exclusive) {
        return () => {
          el.removeEventListener("pointerdown", press);
        };
      }
      const key = id();
      countHandle(key, 1);
      return () => {
        el.removeEventListener("pointerdown", press);
        countHandle(key, -1);
      };
    },
    bindOverlay(el: HTMLElement) {
      placeOverlay(el);
      return () => {
        if (el.isConnected && el.matches(":popover-open")) {
          el.hidePopover();
        }
      };
    },
    keyDown(event: KeyboardEvent, id: string, el: HTMLElement) {
      const owner = el.hasAttribute("data-dnd-handle") ? ownerOf(el, id) : el;
      if (owner !== undefined && (owner !== el || !handled(id))) {
        keyDown(event, id, owner, el);
      }
    },
    move(id: string, index: number, list?: string) {
      const value = committed();
      const from = containerOf(value, id);
      const to = list ?? from?.id;
      if (from === undefined || to === undefined) {
        return false;
      }
      const next = moveItem(value, id, to, index);
      const draft: DndDraft = { active: id, kind: "item", sensor: "keyboard", items: value };
      if (sameLists(next, value) || !allowed(draft, { lists: next, list: to, index }, null)) {
        return false;
      }
      const details: DndCommit = {
        reason: "imperative",
        active: id,
        kind: "item",
        from: from.id,
        to,
        index,
        projection: null,
        target: null,
      };
      const done = hostCall(() => options.commit(next, details)) === true;
      if (done) {
        recordMove(value, next, id);
      }
      return done;
    },
    undo() {
      return travel("undo");
    },
    redo() {
      return travel("redo");
    },
    canUndo(state: State) {
      return sameLists(options.lists(state), latest.get().lists) && moves.canUndo();
    },
    canRedo(state: State) {
      return sameLists(options.lists(state), latest.get().lists) && moves.canRedo();
    },
    refresh() {
      const draft = runtime().drag;
      if (draft === null) {
        return;
      }
      const value = committed();
      const { draft: makeDraft } = options;
      const drafted =
        draft.kind === "item" && makeDraft !== undefined
          ? (hostCall(() => makeDraft(value, draft.active)) ?? value)
          : value;
      const items =
        draft.group === undefined ? drafted : withoutGroup(drafted, draft.group, draft.active);
      setRuntime({ drag: { ...draft, items } });
      const kept = session.get();
      if (kept !== null) {
        session.set({ ...kept, from: value });
      }
      remeasureAfterCommit(kept?.rects);
    },
    cancel() {
      end(true);
    },
    driver,
  };
}

export type DndEngine<State extends DndHostState> = ReturnType<typeof createDnd<State>>;
