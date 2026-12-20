import {
  type ActorRefFrom,
  assertEvent,
  assign,
  emit,
  enqueueActions,
  fromCallback,
  type MetaObject,
  type SetupTypes,
  setup,
} from "xstate";

import { awaitWork } from "./await-work";

export type PressView = "idle" | "pending" | "done" | "error" | "retry" | "again";

export type PressResult = void | PromiseLike<void>;

export type PressAfterHold = "idle" | "again";

export type PressSettledView = "idle" | "done" | "error";

export type PressFlowEvent =
  | Readonly<{ type: "action.press"; result: PressResult }>
  | Readonly<{ type: "toggle.press"; pressed: boolean; result: PressResult }>
  | Readonly<{ type: "toggle.set"; pressed: boolean }>
  | Readonly<{ type: "save.settled"; press: number; failed: boolean }>
  | Readonly<{
      type: "timing.set";
      holdFor: number | null;
      afterHold: PressAfterHold;
      failFor: number | null;
    }>
  | Readonly<{ type: "view.set"; view: PressSettledView }>
  | Readonly<{ type: "reset" }>;

export type PressFlowEmitted =
  | Readonly<{ type: "error"; error: unknown }>
  | Readonly<{ type: "celebrate" }>;

type PressFlowContext = {
  pressed: boolean;
  saving: number;
  latest: number;
  before: boolean;
  error: unknown;
  holdFor: number | null;
  afterHold: PressAfterHold;
  failFor: number | null;
  readonly start: PressSettledView;
};

export type PressFlowInput = Readonly<{
  pressed?: boolean;
  holdFor: number | null;
  afterHold?: PressAfterHold;
  failFor: number | null;
  view?: PressSettledView;
}>;

const machineTypes: SetupTypes<
  PressFlowContext,
  PressFlowEvent,
  Record<string, never>,
  string,
  PressFlowInput,
  undefined,
  PressFlowEmitted,
  MetaObject
> = {};

function isWork(result: PressResult): result is PromiseLike<void> {
  return typeof result === "object" && result !== null && "then" in result;
}

export function runPress(job: (() => PressResult) | undefined): PressResult {
  try {
    return job?.();
  } catch (cause) {
    return Promise.reject(cause);
  }
}

export const pressFlowMachine = setup({
  types: machineTypes,
  actors: {
    work: awaitWork,
    save: fromCallback<PressFlowEvent, Readonly<{ result: PromiseLike<void>; press: number }>>(
      ({ input, sendBack }) => {
        let live = true;
        input.result.then(
          () => {
            if (live) {
              sendBack({ type: "save.settled", press: input.press, failed: false });
            }
            return undefined;
          },
          () => {
            if (live) {
              sendBack({ type: "save.settled", press: input.press, failed: true });
            }
            return undefined;
          },
        );
        return () => {
          live = false;
        };
      },
    ),
  },
  delays: {
    hold: ({ context }) => {
      return context.holdFor ?? 0;
    },
    fail: ({ context }) => {
      return context.failFor ?? 0;
    },
  },
  guards: {
    hasWork: ({ event }) => {
      return event.type === "action.press" && isWork(event.result);
    },
    holds: ({ context }) => {
      return context.holdFor !== null;
    },
    holdsToAgain: ({ context }) => {
      return context.holdFor !== null && context.afterHold === "again";
    },
    fails: ({ context }) => {
      return context.failFor !== null;
    },
    startsDone: ({ context }) => {
      return context.start === "done";
    },
    startsError: ({ context }) => {
      return context.start === "error";
    },
    setsDone: ({ event }) => {
      return event.type === "view.set" && event.view === "done";
    },
    setsError: ({ event }) => {
      return event.type === "view.set" && event.view === "error";
    },
  },
}).createMachine({
  id: "press-flow",
  context: ({ input }) => {
    const pressed = input.pressed ?? false;
    return {
      pressed,
      saving: 0,
      latest: 0,
      before: pressed,
      error: undefined,
      holdFor: input.holdFor,
      afterHold: input.afterHold ?? "idle",
      failFor: input.failFor,
      start: input.view ?? "idle",
    };
  },
  on: {
    "timing.set": {
      actions: assign(({ event }) => {
        return { holdFor: event.holdFor, afterHold: event.afterHold, failFor: event.failFor };
      }),
    },
    "toggle.set": {
      actions: assign(({ event }) => {
        return { pressed: event.pressed };
      }),
    },
    "toggle.press": {
      actions: enqueueActions(({ context, event, enqueue }) => {
        const press = context.latest + 1;
        enqueue.assign({ pressed: event.pressed, before: context.pressed, latest: press });
        if (event.pressed) {
          enqueue.emit({ type: "celebrate" });
        }
        if (isWork(event.result)) {
          enqueue.assign({ saving: context.saving + 1 });
          enqueue.spawnChild("save", {
            id: `save-${String(press)}`,
            input: { result: event.result, press },
          });
        }
      }),
    },
    "save.settled": {
      actions: enqueueActions(({ context, event, enqueue }) => {
        enqueue.assign({ saving: Math.max(0, context.saving - 1) });
        enqueue.stopChild(`save-${String(event.press)}`);
        if (event.failed && event.press === context.latest) {
          enqueue.assign({ pressed: context.before });
        }
      }),
    },
    "view.set": [
      { guard: "setsDone", target: ".done" },
      { guard: "setsError", target: ".error" },
      { target: ".idle" },
    ],
    reset: { target: ".idle" },
  },
  initial: "start",
  states: {
    start: {
      always: [
        { guard: "startsDone", target: "done" },
        { guard: "startsError", target: "error" },
        { target: "idle" },
      ],
    },
    idle: {
      on: { "action.press": [{ guard: "hasWork", target: "pending" }, { target: "done" }] },
    },
    pending: {
      invoke: {
        src: "work",
        input: ({ event }) => {
          assertEvent(event, "action.press");
          const { result } = event;
          return () => result as PromiseLike<void>;
        },
        onDone: { target: "done" },
        onError: {
          target: "error",
          actions: [
            assign(({ event }) => {
              return { error: event.error };
            }),
            emit(({ event }) => {
              return { type: "error", error: event.error } as const;
            }),
          ],
        },
      },
    },
    done: {
      after: {
        hold: [
          { guard: "holdsToAgain", target: "again" },
          { guard: "holds", target: "idle" },
        ],
      },
      on: {
        "action.press": [
          { guard: "hasWork", target: "pending" },
          { target: "done", reenter: true },
        ],
      },
    },
    error: {
      after: { fail: { guard: "fails", target: "retry" } },
      on: { "action.press": [{ guard: "hasWork", target: "pending" }, { target: "done" }] },
    },
    retry: {
      on: { "action.press": [{ guard: "hasWork", target: "pending" }, { target: "done" }] },
    },
    again: {
      on: { "action.press": [{ guard: "hasWork", target: "pending" }, { target: "done" }] },
    },
  },
});

export type PressFlowActor = ActorRefFrom<typeof pressFlowMachine>;

export function pressViewOf(value: PressView | "start"): PressView {
  return value === "start" ? "idle" : value;
}
