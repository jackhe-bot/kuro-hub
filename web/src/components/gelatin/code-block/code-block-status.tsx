"use client";

import { RollingNumber } from "@/components/gelatin/rolling-number/rolling-number";
import { useMessages } from "@/components/gelatin/controls/messages";
import type { PartRegistry } from "@/components/gelatin/hooks/part-registry";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";
import { createSourceAtom, type ReadonlyAtom } from "@xstate/store";
import { useAtom } from "@xstate/store-react";
import { type ReactNode, use } from "react";

import {
  type CodeBlockSource,
  CodeBlockStreamContext,
  lineCountOf,
  shownCodeIn,
  useCodeBlockRegistry,
} from "./code-block-context";
import { codeBlockMessages } from "./code-block-messages";

const codeBlockStatus = tv({
  slots: {
    root: "flex shrink-0 items-center gap-2 pe-1 text-xs leading-4 whitespace-nowrap text-[color:var(--code-muted,var(--color-muted-foreground))] [&>svg:not([class*='size-'])]:size-3.5",
    count: "font-mono tabular-nums",
    wrote: "transition-opacity duration-(--duration-fade) ease-(--ease-fade) starting:opacity-0",
  },
});

type CodeBlockStatusProps = Omit<PartProps<"span">, "children"> & {
  children?: ReactNode;
};

const lineCounts = new WeakMap<PartRegistry<CodeBlockSource>, ReadonlyAtom<number>>();

function lineCountAtom(registry: PartRegistry<CodeBlockSource>): ReadonlyAtom<number> {
  const known = lineCounts.get(registry);
  if (known !== undefined) {
    return known;
  }
  const made = createSourceAtom({
    getSnapshot: () => {
      return lineCountOf(shownCodeIn(registry));
    },
    subscribe: registry.subscribe,
  });
  lineCounts.set(registry, made);
  return made;
}

export function CodeBlockStatus({ children, className, render, ...props }: CodeBlockStatusProps) {
  const registry = useCodeBlockRegistry("CodeBlockStatus");
  const { streaming, streamed, interrupted } = use(CodeBlockStreamContext);
  const messages = useMessages("codeBlock", codeBlockMessages);
  const lineCount = useAtom(lineCountAtom(registry));
  if (!streamed) {
    return null;
  }
  const slots = codeBlockStatus();
  const wrote = !streaming && interrupted === undefined;
  const counting = streaming && lineCount > 0;
  return renderElement(
    "span",
    {
      ...props,
      "data-slot": "code-block-status",
      "data-streaming": streaming ? "" : undefined,
      className: slots.root({ className: resolveClassName(className, {}) }),
      children: (
        <>
          {streaming ? children : null}
          {streaming ? <span className="shimmer">{messages.writing}</span> : null}
          {counting ? (
            <span className={slots.count()}>
              <RollingNumber value={lineCount} /> {messages.lines(String(lineCount))}
            </span>
          ) : null}
          {wrote ? (
            <span className={slots.wrote()}>{messages.wrote(String(lineCount))}</span>
          ) : null}
        </>
      ),
    },
    render,
  );
}
