"use client";

import { CopyButton } from "@/components/gelatin/copy-button/copy-button";
import { useMessages } from "@/components/gelatin/controls/messages";
import { tv } from "@/components/gelatin/styles/tv";
import { type ComponentProps, use } from "react";

import {
  CodeBlockRowContext,
  CodeBlockStreamContext,
  shownCodeIn,
  useCodeBlockRegistry,
} from "./code-block-context";
import { codeBlockMessages } from "./code-block-messages";
import { codeBlockEndStrip } from "./code-block-variants";

const codeBlockCopySlot = tv({
  base: "flex shrink-0",
  variants: {
    streamed: {
      true: "transition-opacity duration-(--duration-fade) ease-(--ease-fade) starting:opacity-0",
    },
  },
});

type CodeBlockCopyButtonProps = Omit<ComponentProps<typeof CopyButton>, "value" | "getValue">;

export function CodeBlockCopyButton({ "aria-label": label, ...props }: CodeBlockCopyButtonProps) {
  const registry = useCodeBlockRegistry("CodeBlockCopyButton");
  const { streaming, streamed } = use(CodeBlockStreamContext);
  const messages = useMessages("codeBlock", codeBlockMessages);
  const inRow = use(CodeBlockRowContext);
  if (streaming) {
    return null;
  }
  if (inRow) {
    return (
      <span data-slot="code-block-copy-slot" className={codeBlockCopySlot({ streamed })}>
        <CopyButton
          variant="ghost"
          size="icon-xs"
          aria-label={label ?? messages.copy}
          getValue={() => shownCodeIn(registry)}
          {...props}
        />
      </span>
    );
  }
  return (
    <div
      data-slot="code-block-copy-float"
      dir="ltr"
      className={codeBlockEndStrip({
        float: true,
        className: [codeBlockCopySlot({ streamed }), "pe-2.5"],
      })}
    >
      <CopyButton
        variant="ghost"
        size="icon-xs"
        aria-label={label ?? messages.copy}
        getValue={() => shownCodeIn(registry)}
        {...props}
      />
    </div>
  );
}
