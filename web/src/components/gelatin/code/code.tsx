"use client";

import { codePalette } from "@/components/gelatin/styles/code-palette";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";
import type { VariantProps } from "tailwind-variants/config";

import { CodeTokens } from "./code-tokens";
import { highlightNodes, useHighlightLanguage } from "./highlighter";

const codeVariants = tv({
  extend: codePalette,
  base: "bg-foreground/6 box-decoration-clone [text-align:-webkit-match-parent] font-mono font-normal wrap-break-word text-[color:var(--code-token,var(--color-foreground))] [direction:ltr] [unicode-bidi:isolate] supports-[text-align:match-parent]:[text-align:match-parent]",
  variants: {
    size: {
      default: "rounded-[0.25em] px-[0.375em] py-[0.125em] text-[0.875em] radius-picked:rounded-sm",
      xs: "rounded-sm px-1 py-0.5 text-xs leading-4",
    },
  },
  defaultVariants: { size: "default" },
});

function textOf(children: CodeProps["children"]): string | undefined {
  if (typeof children === "string" || typeof children === "number") {
    return String(children);
  }
  if (!Array.isArray(children)) {
    return undefined;
  }
  const items: ReadonlyArray<ReactNode> = children;
  const parts: Array<string> = [];
  for (const part of items) {
    const text = textPart(part);
    if (text === undefined) {
      return undefined;
    }
    parts.push(text);
  }
  return parts.join("");
}

function textPart(part: ReactNode): string | undefined {
  return typeof part === "string" || typeof part === "number" ? String(part) : undefined;
}

type CodeProps = PartProps<"code"> &
  VariantProps<typeof codeVariants> & {
    lang?: string;
  };

export function Code({ lang, palette, size, className, children, render, ...props }: CodeProps) {
  const version = useHighlightLanguage(lang);
  const text = textOf(children);
  const nodes =
    lang === undefined || text === undefined || version < 0
      ? undefined
      : highlightNodes(text, lang);
  return renderElement(
    "code",
    {
      ...props,
      "data-slot": "code",
      "data-lang": lang,
      "data-size": size ?? "default",
      className: codeVariants({
        palette: lang === undefined ? "inherit" : palette,
        size,
        className: resolveClassName(className, {}),
      }),
      children: nodes === undefined ? children : <CodeTokens nodes={nodes} />,
    },
    render,
  );
}
