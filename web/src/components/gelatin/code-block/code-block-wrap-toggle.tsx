"use client";

import { Toggle } from "@/components/gelatin/toggle/toggle";
import { useMessages } from "@/components/gelatin/controls/messages";
import { ArrowUDownLeftIcon } from "@phosphor-icons/react/ssr";
import { type ComponentProps, use } from "react";

import { CodeBlockWrapContext } from "./code-block-context";
import { codeBlockMessages } from "./code-block-messages";

type CodeBlockWrapToggleProps = Omit<
  ComponentProps<typeof Toggle>,
  "pressed" | "defaultPressed" | "onPressedChange"
>;

export function CodeBlockWrapToggle({ children, ...props }: CodeBlockWrapToggleProps) {
  const context = use(CodeBlockWrapContext);
  const messages = useMessages("codeBlock", codeBlockMessages);
  if (context === null) {
    throw new Error("CodeBlockWrapToggle must be inside a CodeBlock.");
  }
  return (
    <Toggle
      data-part="code-block-wrap-toggle"
      size="xs"
      className="hit-area w-6 px-0"
      aria-label={messages.wrap}
      pressed={context.wrap}
      onPressedChange={(pressed) => {
        context.setWrap(pressed);
      }}
      {...props}
    >
      {children ?? <ArrowUDownLeftIcon aria-hidden />}
    </Toggle>
  );
}
