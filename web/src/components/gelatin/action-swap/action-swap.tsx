"use client";

import { Button, type ButtonProps } from "@/components/gelatin/button/button";
import type { PressAfterHold, PressResult, PressView } from "@/components/gelatin/flows/press-flow";
import { setRefs } from "@/components/gelatin/hooks/set-refs";
import { rejectNudge } from "@/components/gelatin/styles/reject-nudge";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type ReactNode, useRef } from "react";

import { ActionSwapContext } from "./action-swap-context";
import { useActionSwapFlow, useUndoRest } from "./action-swap-flow";
import { actionSwapVariants } from "./action-swap-variants";

type ActionSwapProps = Omit<ButtonProps, "busy" | "spinnerPlacement" | "children"> & {
  children?: ReactNode;
  action?: () => PressResult;
  pressed?: boolean;
  defaultPressed?: boolean;
  onPressedChange?: (pressed: boolean) => PressResult;
  holdFor?: number;
  afterHold?: PressAfterHold;
  failFor?: number;
  onError?: (cause: unknown) => void;
  doneTone?: "success" | "plain";
  pressWhileDone?: "run" | "ignore" | "reset";
  pressWhilePending?: "ignore" | "stop";
  onStop?: () => void;
};

function variantOf(
  view: PressView,
  idle: ButtonProps["variant"],
  doneTone: "success" | "plain",
): ButtonProps["variant"] {
  if (view === "idle" || view === "pending" || (view !== "error" && doneTone === "plain")) {
    return idle;
  }
  return view === "error" ? "destructive-outline" : "outline";
}

function toneOf(view: PressView, toggle: boolean, doneTone: "success" | "plain") {
  if (toggle || (view === "done" && doneTone === "plain")) {
    return "plain";
  }
  if (view === "pending" || view === "done" || view === "error") {
    return view;
  }
  return "plain";
}

function sizeOf(size: ButtonProps["size"]) {
  if (size?.startsWith("icon") === true) {
    return "icon";
  }
  return size === "xs" || size === "sm" || size === "lg" || size === "xl" ? size : "default";
}

export function ActionSwap({
  action,
  pressed,
  defaultPressed,
  onPressedChange,
  holdFor,
  afterHold = "idle",
  failFor = 1600,
  onError,
  doneTone = "success",
  pressWhileDone = "run",
  pressWhilePending = "ignore",
  onStop,
  variant = "default",
  size,
  disabled,
  onClick,
  onPointerEnter,
  onPointerLeave,
  className,
  children,
  ref,
  ...props
}: ActionSwapProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const flow = useActionSwapFlow({
    action,
    pressed,
    defaultPressed,
    onPressedChange,
    holdFor,
    afterHold,
    failFor,
    onFail: (cause) => {
      rejectNudge(buttonRef.current, { distance: 4 });
      onError?.(cause);
    },
  });
  const rest = useUndoRest(flow.toggle && flow.pressed);
  const { view } = flow;
  const pending = view === "pending";
  const held = view === "done" && pressWhileDone === "ignore" && !flow.toggle;
  const stoppable = pending && pressWhilePending === "stop";
  const resets = view === "done" && pressWhileDone === "reset" && !flow.toggle;
  const state = { view, error: flow.error, undo: rest.undo, toggle: flow.toggle };
  return (
    <ActionSwapContext value={state}>
      <Button
        {...props}
        ref={(node) => {
          return setRefs(node, buttonRef, ref);
        }}
        data-action-swap=""
        data-view={view}
        data-loading={pending ? "" : undefined}
        aria-busy={flow.busy || undefined}
        aria-pressed={flow.toggle ? flow.pressed : undefined}
        variant={variantOf(view, variant, doneTone)}
        size={size}
        disabled={disabled === true || (pending && !stoppable)}
        focusableWhenDisabled={(pending && !stoppable) || undefined}
        className={(buttonState) => {
          return actionSwapVariants({
            size: sizeOf(size),
            tone: toneOf(view, flow.toggle, doneTone),
            className: [
              held ? "cursor-default active:scale-100" : "",
              resolveClassName(className, buttonState),
            ],
          });
        }}
        onPointerEnter={(event) => {
          onPointerEnter?.(event);
          rest.enter(event.nativeEvent);
        }}
        onPointerLeave={(event) => {
          onPointerLeave?.(event);
          rest.leave();
        }}
        onClick={(event, details) => {
          onClick?.(event, details);
          if (!event.defaultPrevented && !held) {
            rest.end();
            if (stoppable || resets) {
              flow.reset();
              if (stoppable) {
                onStop?.();
              }
            } else {
              flow.press();
            }
          }
          return undefined;
        }}
      >
        {children}
      </Button>
    </ActionSwapContext>
  );
}
