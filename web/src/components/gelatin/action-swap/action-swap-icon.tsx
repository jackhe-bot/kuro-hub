"use client";

import { Spinner } from "@/components/gelatin/spinner/spinner";
import type { PressView } from "@/components/gelatin/flows/press-flow";
import { useChangeCount } from "@/components/gelatin/hooks/use-change-count";
import { usePrevious } from "@/components/gelatin/hooks/use-previous";
import type { ComponentProps, ReactNode } from "react";

import { useActionSwap } from "./action-swap-context";
import { actionSwapIconVariants } from "./action-swap-variants";

type ActionSwapIconProps = Omit<ComponentProps<"span">, "children"> & {
  children: (view: PressView, details: Readonly<{ undo: boolean }>) => ReactNode;
};

export function ActionSwapIcon({ children, className, ...props }: ActionSwapIconProps) {
  const { view, undo, toggle } = useActionSwap("ActionSwapIcon");
  const previous = usePrevious(view);
  const changes = useChangeCount(view);
  const slots = actionSwapIconVariants({
    swapped: changes > 0,
    wipe: changes > 0 && view === "done" && !toggle,
  });
  const icon = children(view, { undo });
  const shown = (icon !== null && icon !== undefined && icon !== false) || view === "pending";
  const left = previous === undefined ? null : children(previous, { undo: false });
  const leaving =
    changes > 0 && previous !== undefined && (left !== null || previous === "pending");
  return (
    <span aria-hidden {...props} data-slot="action-swap-icon" className={slots.root({ className })}>
      {leaving ? (
        <span key={`leave-${String(changes)}`} data-swap="leaving" className={slots.leave()}>
          {left ?? <Spinner />}
        </span>
      ) : null}
      {shown ? (
        <span key={`${view}-${String(changes)}`} className={slots.enter()}>
          {icon ?? <Spinner />}
        </span>
      ) : null}
    </span>
  );
}
