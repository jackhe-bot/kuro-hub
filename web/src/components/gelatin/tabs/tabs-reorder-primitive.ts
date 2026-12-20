import { copyItem } from "@/components/gelatin/dnd/dnd-copy-item";
import { afterCommit } from "@/components/gelatin/dnd/dnd-dom";
import type { DndDriver } from "@/components/gelatin/dnd/dnd-driver";
import { createDnd, type DndHostState, type DndReason, dndState } from "@/components/gelatin/dnd/dnd-engine";
import type { DndContainer } from "@/components/gelatin/dnd/dnd-lists";
import { crossedLock, moveRange } from "@/components/gelatin/dnd/dnd-locks";
import { dndMessages, type DndMessages } from "@/components/gelatin/dnd/dnd-messages";
import { restrictToHorizontalAxis, restrictToVerticalAxis } from "@/components/gelatin/dnd/dnd-modifiers";
import { SORTING_STRATEGIES } from "@/components/gelatin/dnd/dnd-strategies";
import {
  announce,
  type ChangeDetails,
  createChange,
  definePrimitive,
  elements,
  isRTL,
  live,
  matchesShortcut,
} from "@ui-sdk/core";
import { numberFormatter } from "@ui-sdk/core/number";

import { type TabsMessages, tabsMessages } from "./tabs-messages";

type TabsOrderChangeReason = "drag" | "move-key" | "imperative";

export type TabsMoveTarget = "previous" | "next" | "first" | "last";

export type TabsReorderOptions = {
  order?: readonly string[];
  defaultOrder?: readonly string[];
  onOrderChange?: (order: string[], details: ChangeDetails<TabsOrderChangeReason>) => void;
  controller?: DndDriver;
  messages?: TabsMessages;
  locale?: string;
  instructions?: string;
};

export type TabsReorderItemProps = {
  value: string;
  locked?: boolean;
  disabled?: boolean;
};

type TabsReorderState = DndHostState & { order: string[] };

const LIST = "tabs";

const HELD = "held-by-lock";

const OFF_ROW = 32;

const REASONS = {
  drag: "drag",
  keyboard: "move-key",
  imperative: "imperative",
  undo: "imperative",
} as const satisfies Record<DndReason, TabsOrderChangeReason>;

function engineWords(words: TabsMessages): DndMessages {
  return {
    instructions: words.instructions,
    picked: words.grabbed,
    moved: words.moved,
    dropped: words.dropped,
    canceled: words.canceled,
    handle: words.reorder,
    board: dndMessages.board,
  };
}

const COPY_DROPS = [
  "role",
  "aria-selected",
  "aria-controls",
  "aria-keyshortcuts",
  "aria-disabled",
] as const;

export const tabsReorder = definePrimitive({
  name: "tabs-reorder",
  options: {
    order: "value",
    defaultOrder: "value",
    onOrderChange: "callback",
    controller: "value",
    messages: "value",
    locale: "string",
    instructions: "string",
  },
  controlled: ["order"],
  live: ["dndOver"],
  state: (options: TabsReorderOptions) => {
    const initial: TabsReorderState = {
      order: [...(options.order ?? options.defaultOrder ?? [])],
      ...dndState(),
    };
    return initial;
  },
  sync: (options) => {
    return options.order === undefined ? {} : { order: [...options.order] };
  },
  api: (context) => {
    const change = createChange(context);
    const words = () => {
      return context.options().messages ?? tabsMessages;
    };
    const number = (value: number) => {
      return numberFormatter(context.options().locale).format(value);
    };
    const itemProps = (key: string) => {
      return context.props<TabsReorderItemProps>("item", key);
    };
    const locked = () => {
      const keys: string[] = [];
      for (const item of elements<TabsReorderItemProps>(context, "item")) {
        if (item.props.locked === true) {
          keys.push(item.key);
        }
      }
      return keys;
    };
    const label = (key: string) => {
      const text = context.element("item", key)?.textContent?.trim() ?? "";
      return text === "" ? key : text;
    };
    const vertical = () => {
      return context.element("root")?.getAttribute("data-orientation") === "vertical";
    };
    const engine = createDnd(context, {
      slots: { root: "root", item: "item", overlay: "overlay" },
      lists: (state): readonly DndContainer[] => {
        return [{ id: LIST, items: state.order }];
      },
      commit: (lists, details) => {
        const next = lists[0]?.items ?? [];
        const { order } = context.store.get();
        if (
          (next.length === order.length &&
            next.every((key, index) => {
              return order[index] === key;
            })) ||
          crossedLock(order, next, locked()) !== undefined
        ) {
          return false;
        }
        return change("order", [...next], { reason: REASONS[details.reason] });
      },
      settings: () => {
        return {
          strategy: vertical() ? "vertical" : "horizontal",
          overlay: true,
          activation: { distance: 4, delay: 0 },
          modifiers: [vertical() ? restrictToVerticalAxis : restrictToHorizontalAxis],
          glide: true,
          locale: context.options().locale,
        };
      },
      strategy: () => {
        return SORTING_STRATEGIES[vertical() ? "vertical" : "horizontal"];
      },
      canDrag: (key) => {
        const props = itemProps(key);
        return props?.disabled !== true && props?.locked !== true;
      },
      resolve: ({ active, over, point, rect }) => {
        if (point !== null) {
          const across = vertical()
            ? point.x < rect.left - OFF_ROW || point.x > rect.right + OFF_ROW
            : point.y < rect.top - OFF_ROW || point.y > rect.bottom + OFF_ROW;
          if (across) {
            return { over: null, target: null };
          }
        }
        if (over === null) {
          return undefined;
        }
        const { order, dnd } = context.store.get();
        const lock = locked();
        if (lock.length === 0) {
          return undefined;
        }
        const { first, last } = moveRange(order, active, lock);
        const at = order.indexOf(over);
        const edge = at < first ? order[first] : at > last ? order[last] : undefined;
        if (at === -1 || edge === undefined) {
          return { over, target: null };
        }
        if (dnd.target?.key !== HELD) {
          const crossed = at < first ? order[first - 1] : order[last + 1];
          announce(words().blocked(label(active), label(crossed ?? over)), {
            priority: "assertive",
          });
        }
        return { over: edge, target: { key: HELD, data: null } };
      },
      label,
      messages: () => {
        return engineWords(words());
      },
      instructions: () => {
        return context.options().instructions;
      },
    });
    const move = (key: string, target: TabsMoveTarget) => {
      const { order } = context.store.get();
      const { index, first, last } = moveRange(order, key, locked());
      if (index < 0 || itemProps(key)?.disabled === true || itemProps(key)?.locked === true) {
        return false;
      }
      const to = {
        previous: Math.max(first, index - 1),
        next: Math.min(last, index + 1),
        first,
        last,
      }[target];
      if (to === index || !engine.move(key, to)) {
        return false;
      }
      announce(words().moved(label(key), number(to + 1), number(order.length)));
      return true;
    };
    return {
      engine,
      pickUp: engine.driver.pickUp,
      carry: engine.driver.carry,
      drop: engine.driver.drop,
      putBack: engine.driver.putBack,
      move,
      instructions: () => {
        return context.options().instructions;
      },
      keydown(event: KeyboardEvent, key: string, el: HTMLElement) {
        const backKeys = vertical() ? ["alt+up"] : [isRTL(el) ? "alt+right" : "alt+left"];
        const onKeys = vertical() ? ["alt+down"] : [isRTL(el) ? "alt+left" : "alt+right"];
        const back = backKeys.some((keys) => {
          return matchesShortcut(event, keys);
        });
        const on = onKeys.some((keys) => {
          return matchesShortcut(event, keys);
        });
        if (!back && !on) {
          return;
        }
        event.preventDefault();
        if (move(key, back ? "previous" : "next")) {
          afterCommit(context.element("root") ?? undefined, () => {
            if (el.ownerDocument.activeElement !== el) {
              el.focus({ preventScroll: true });
            }
          });
        }
      },
      copy: (host: HTMLElement, key: string) => {
        const tab = context.element("item", key);
        return tab === null || tab === undefined
          ? undefined
          : copyItem(tab, host, { slot: "tabs-copy", drop: COPY_DROPS }).stop;
      },
    };
  },
  slots: (slot) => {
    return {
      root: slot<object, Readonly<{ order: readonly string[] }>>({
        live: live((state, part) => {
          const { drag, dropping, leaving } = state.dnd;
          return {
            ...part.api.engine.rootLive(state),
            "data-reordering":
              drag === null && dropping === null && leaving === null ? undefined : "",
          };
        }),
        state: (state) => {
          return { order: state.order };
        },
        bind: (_el, part) => {
          return part.api.engine.bindRoot();
        },
      }),
      item: slot<TabsReorderItemProps>({
        props: { value: "string", locked: "boolean", disabled: "boolean" },
        attrs: (state, part) => {
          const { value, locked: fixed, disabled } = part.props;
          const off = fixed === true || disabled === true;
          return {
            ...part.api.engine.itemAttrs(state, value, { aria: false }),
            "data-locked": fixed === true ? "" : undefined,
            "aria-describedby": off ? undefined : part.api.instructions(),
          };
        },
        on: {
          keydown: (event, { el, api, props }) => {
            if (el !== undefined && event.target === el) {
              api.keydown(event, props.value, el);
            }
          },
        },
        bind: (el, part) => {
          return part.api.engine.bindItem(
            el,
            () => {
              return part.props.value;
            },
            () => {
              return part.props.disabled === true || part.props.locked === true;
            },
          );
        },
      }),
      overlay: slot<object, Readonly<{ active: string | null }>>({
        present: (state, part) => {
          return part.api.engine.overlayPresent(state);
        },
        attrs: (state, part) => {
          return part.api.engine.overlayAttrs(state);
        },
        state: (state, part) => {
          return { active: part.api.engine.overlayActive(state) };
        },
        bind: (el, part) => {
          return part.api.engine.bindOverlay(el);
        },
      }),
    };
  },
  agent: { actions: ["move"] },
});
