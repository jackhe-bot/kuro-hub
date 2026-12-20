"use client";

import { useMessages } from "@/components/gelatin/controls/messages";
import { cn } from "@/components/gelatin/styles/cn";
import { tv } from "@/components/gelatin/styles/tv";
import { SquareIcon, WarningCircleIcon } from "@phosphor-icons/react/ssr";
import { use, type ComponentProps } from "react";

import { CodeBlockStreamContext } from "./code-block-context";
import { codeBlockMessages } from "./code-block-messages";

const codeBlockNote = tv({
  base: "flex items-center gap-2 border-t px-4 py-2 text-xs leading-4 [&_svg]:size-3.5 [&_svg]:shrink-0",
  variants: {
    kind: {
      stopped: "text-[color:var(--code-muted,var(--color-muted-foreground))]",
      "cut-off": "text-destructive",
    },
  },
});

type CodeBlockNoteProps = Omit<ComponentProps<"p">, "children">;

export function CodeBlockNote({ className, ...props }: CodeBlockNoteProps) {
  const { streaming, interrupted } = use(CodeBlockStreamContext);
  const messages = useMessages("codeBlock", codeBlockMessages);
  if (streaming || interrupted === undefined) {
    return null;
  }
  return (
    <p
      data-slot="code-block-note"
      data-kind={interrupted}
      className={cn(codeBlockNote({ kind: interrupted }), className)}
      {...props}
    >
      {interrupted === "cut-off" ? (
        <WarningCircleIcon aria-hidden />
      ) : (
        <SquareIcon weight="fill" aria-hidden />
      )}
      {interrupted === "cut-off" ? messages.cutOff : messages.stopped}
    </p>
  );
}
