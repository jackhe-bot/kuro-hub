"use client";

import {
  type PressAfterHold,
  type PressResult,
  type PressView,
  pressFlowMachine,
  pressViewOf,
  runPress,
} from "@/components/gelatin/flows/press-flow";
import { useActorEmitted } from "@/components/gelatin/hooks/use-actor-emitted";
import { usePaintedSnapshot } from "@/components/gelatin/hooks/use-painted-snapshot";
import { usePushOnChange } from "@/components/gelatin/hooks/use-push-on-change";
import { useTimeout } from "@/components/gelatin/hooks/use-timeout";
import { hasFineHoverPointer, isHoverPointer } from "@/components/gelatin/styles/hover-pointer";
import { useActorRef } from "@xstate/react";
import { useState } from "react";

type ActionSwapFlowOptions = Readonly<{
  action: (() => PressResult) | undefined;
  pressed: boolean | undefined;
  defaultPressed: boolean | undefined;
  onPressedChange: ((pressed: boolean) => PressResult) | undefined;
  holdFor: number | undefined;
  afterHold: PressAfterHold;
  failFor: number;
  onFail: (cause: unknown) => void;
}>;

export function useActionSwapFlow(options: ActionSwapFlowOptions) {
  const {
    pressed: pressedProp,
    defaultPressed,
    onPressedChange,
    holdFor,
    afterHold,
    failFor,
  } = options;
  const toggle =
    pressedProp !== undefined || defaultPressed !== undefined || onPressedChange !== undefined;
  const actor = useActorRef(pressFlowMachine, {
    input: {
      pressed: pressedProp ?? defaultPressed ?? false,
      holdFor: holdFor ?? null,
      afterHold,
      failFor,
    },
  });
  usePushOnChange([holdFor, afterHold, failFor], () => {
    actor.send({ type: "timing.set", holdFor: holdFor ?? null, afterHold, failFor });
  });
  const shown = usePaintedSnapshot(actor);
  const optimistic = shown.context.pressed;
  const saving = shown.context.saving > 0;
  const { error } = shown.context;
  const flowView = pressViewOf(shown.value);
  useActorEmitted(actor, "error", (event) => {
    if (event.type === "error") {
      options.onFail(event.error);
    }
  });
  const pressed = pressedProp ?? optimistic;
  const view: PressView = toggle ? (pressed ? "done" : "idle") : flowView;
  return {
    toggle,
    pressed,
    view,
    error,
    busy: view === "pending" || saving,
    reset: () => {
      actor.send({ type: "reset" });
    },
    press: () => {
      if (toggle) {
        const next = !(pressedProp ?? actor.getSnapshot().context.pressed);
        actor.send({
          type: "toggle.press",
          pressed: next,
          result: runPress(() => onPressedChange?.(next)),
        });
        return;
      }
      actor.send({ type: "action.press", result: runPress(options.action) });
    },
  };
}

const UNDO_REST_MS = 400;

type UndoRest = "none" | "hovering" | "rested";

export function useUndoRest(active: boolean) {
  const [rest, setRest] = useState<UndoRest>("none");
  useTimeout(
    () => {
      setRest("rested");
    },
    active && rest === "hovering" ? UNDO_REST_MS : undefined,
  );
  return {
    undo: active && rest === "rested",
    enter: (event: PointerEvent) => {
      if (active && rest === "none" && isHoverPointer(event) && hasFineHoverPointer()) {
        setRest("hovering");
      }
    },
    leave: () => {
      setRest("none");
    },
    end: () => {
      setRest("none");
    },
  };
}
