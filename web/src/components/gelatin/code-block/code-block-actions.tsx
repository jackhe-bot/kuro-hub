"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";
import { type ReactNode, use } from "react";

import { CodeBlockRowContext } from "./code-block-context";
import { codeBlockEndStrip } from "./code-block-variants";

type CodeBlockActionsProps = Omit<PartProps<"div">, "children"> & { children?: ReactNode };

export function CodeBlockActions({ className, render, ...props }: CodeBlockActionsProps) {
  const inRow = use(CodeBlockRowContext);
  return (
    <CodeBlockRowContext value>
      {renderElement(
        "div",
        {
          ...props,
          "data-slot": "code-block-actions",
          "data-float": inRow ? undefined : "",
          dir: inRow ? undefined : "ltr",
          className: codeBlockEndStrip({
            float: !inRow,
            className: resolveClassName(className, {}),
          }),
        },
        render,
      )}
    </CodeBlockRowContext>
  );
}
