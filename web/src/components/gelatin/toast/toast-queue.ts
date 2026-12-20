import {
  createToaster as createUiSdkToaster,
  toast as uiSdkToast,
  type ToastDismissDetails,
  type Toaster,
  type ToastOptions,
} from "@ui-sdk/react/toast";
import { createStore } from "@xstate/store";
import { isValidElement, type ReactNode } from "react";

type ToastType = "default" | "success" | "error" | "info" | "warning" | "loading";

export type QueueToastOptions = ToastOptions<ReactNode> & {
  dedupe?: boolean;
};

type Show = (message: ReactNode | QueueToastOptions, options?: QueueToastOptions) => string;

type UiSdkToaster = Toaster<ReactNode>;

export type ToastQueue = Show & {
  success: Show;
  error: Show;
  info: Show;
  warning: Show;
  loading: Show;
  promise: UiSdkToaster["promise"];
  update: UiSdkToaster["update"];
  dismiss: UiSdkToaster["dismiss"];
  toasts: UiSdkToaster["toasts"];
  subscribe: UiSdkToaster["subscribe"];
};

const BASES = new WeakMap<ToastQueue, UiSdkToaster>();

export type ToastRepeat = Readonly<{ count: number; moved: boolean }>;

const REPEATS = new WeakMap<UiSdkToaster, DedupeStore>();

function isOptions(message: ReactNode | QueueToastOptions): message is QueueToastOptions {
  return (
    typeof message === "object" &&
    message !== null &&
    !Array.isArray(message) &&
    !isValidElement(message) &&
    !(Symbol.iterator in message)
  );
}

function keyOf(type: ToastType, options: QueueToastOptions): string | undefined {
  const { title = "", description = "" } = options;
  if (typeof title !== "string" || typeof description !== "string") {
    return undefined;
  }
  return [type, title, description].join("\u0000");
}

type DedupeData = {
  repeats: ReadonlyMap<string, ToastRepeat>;
  liveIds: ReadonlyMap<string, string>;
  moving: ReadonlySet<string>;
  moves: number;
};

function createDedupeStore() {
  const empty: DedupeData = {
    repeats: new Map<string, ToastRepeat>(),
    liveIds: new Map<string, string>(),
    moving: new Set<string>(),
    moves: 0,
  };
  return createStore({
    context: empty,
    on: {
      added: (context, { key }: { key: string }) => {
        const liveIds = new Map(context.liveIds);
        liveIds.delete(key);
        return {
          ...context,
          repeats: new Map(context.repeats).set(key, { count: 1, moved: false }),
          liveIds,
        };
      },
      repeated: (context, { id, count }: { id: string; count: number }) => {
        return { ...context, repeats: new Map(context.repeats).set(id, { count, moved: false }) };
      },
      moved: (
        context,
        { key, from, to, count }: { key: string; from: string; to: string; count: number },
      ) => {
        return {
          repeats: new Map(context.repeats).set(to, { count, moved: true }),
          liveIds: new Map(context.liveIds).set(key, to),
          moving: new Set(context.moving).add(from),
          moves: context.moves + 1,
        };
      },
      closed: (context, { id, key }: { id: string; key: string }) => {
        const repeats = new Map(context.repeats);
        repeats.delete(id);
        if (context.moving.has(id)) {
          const moving = new Set(context.moving);
          moving.delete(id);
          return { ...context, repeats, moving };
        }
        if (context.liveIds.get(key) !== id) {
          return { ...context, repeats };
        }
        const liveIds = new Map(context.liveIds);
        liveIds.delete(key);
        return { ...context, repeats, liveIds };
      },
    },
  });
}

type DedupeStore = ReturnType<typeof createDedupeStore>;

function withDedupe(base: UiSdkToaster): ToastQueue {
  const repeats = createDedupeStore();
  REPEATS.set(base, repeats);

  const liveId = (key: string) => {
    return repeats.getSnapshot().context.liveIds.get(key) ?? key;
  };

  const show = (type: ToastType): Show => {
    return (message, options) => {
      const merged: QueueToastOptions = isOptions(message)
        ? { ...message, ...options }
        : { ...options, title: message };
      const { dedupe = true, ...rest } = merged;
      const kind = rest.type ?? type;
      const key = dedupe ? (rest.id ?? keyOf(kind, rest)) : undefined;
      if (key === undefined) {
        return base({ ...rest, type: kind });
      }
      const dismissed = (id: string) => {
        return (details: ToastDismissDetails) => {
          const moved = repeats.getSnapshot().context.moving.has(id);
          repeats.trigger.closed({ id, key });
          if (!moved) {
            rest.onDismiss?.(details);
          }
        };
      };
      const current = liveId(key);
      const { repeats: counts, moves } = repeats.getSnapshot().context;
      const repeat = counts.get(current);
      const showing = base.toasts();
      if (repeat !== undefined && showing.some((item) => item.id === current)) {
        const count = repeat.count + 1;
        if (showing[0]?.id === current) {
          repeats.trigger.repeated({ id: current, count });
          base.update(current, { ...rest, type: kind, onDismiss: dismissed(current) });
          return key;
        }
        const next = `${key}\u0001${String(moves + 1)}`;
        repeats.trigger.moved({ key, from: current, to: next, count });
        base({ ...rest, id: next, type: kind, onDismiss: dismissed(next) });
        base.dismiss(current);
        return key;
      }
      repeats.trigger.added({ key });
      return base({ ...rest, id: key, type: kind, onDismiss: dismissed(key) });
    };
  };

  const queue: ToastQueue = Object.assign(show("default"), {
    success: show("success"),
    error: show("error"),
    info: show("info"),
    warning: show("warning"),
    loading: show("loading"),
    promise: base.promise.bind(base),
    update: (id: string, options: Parameters<UiSdkToaster["update"]>[1]) => {
      return base.update(liveId(id), options);
    },
    dismiss: (id?: string) => {
      base.dismiss(id === undefined ? undefined : liveId(id));
    },
    toasts: base.toasts,
    subscribe: base.subscribe.bind(base),
  });
  BASES.set(queue, base);
  return queue;
}

export function queueToaster(queue: ToastQueue): UiSdkToaster {
  return BASES.get(queue) ?? uiSdkToast;
}

export function toastRepeat(toaster: UiSdkToaster, id: string): ToastRepeat {
  return REPEATS.get(toaster)?.getSnapshot().context.repeats.get(id) ?? { count: 1, moved: false };
}

export const toast = withDedupe(uiSdkToast);

export function createToaster(options?: Parameters<typeof createUiSdkToaster>[0]): ToastQueue {
  return withDedupe(createUiSdkToaster(options));
}
