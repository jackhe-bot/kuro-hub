"use client";

import { Spoiler } from "@/components/gelatin/spoiler/spoiler";
import { SpoilerTrigger } from "@/components/gelatin/spoiler/spoiler-trigger";
import { useMessages } from "@/components/gelatin/controls/messages";
import type { ReactNode } from "react";

import { codeBlockMessages } from "./code-block-messages";

const LINE_HEIGHT = 20;
const TOP_PADDING = 12;

type CodeBlockFoldProps = {
  enabled: boolean;
  maxLines: number;
  lineCount: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
};

export function CodeBlockFold({
  enabled,
  maxLines,
  lineCount,
  open,
  onOpenChange,
  children,
}: CodeBlockFoldProps) {
  const messages = useMessages("codeBlock", codeBlockMessages);
  if (!enabled) {
    return children;
  }
  return (
    <Spoiler
      maxHeight={TOP_PADDING + maxLines * LINE_HEIGHT}
      open={open}
      onOpenChange={onOpenChange}
      className="items-stretch gap-0"
    >
      {children}
      <SpoilerTrigger
        align="center"
        className="mb-2"
        showLabel={messages.showAll(String(lineCount))}
        hideLabel={messages.showFewer}
      />
    </Spoiler>
  );
}
