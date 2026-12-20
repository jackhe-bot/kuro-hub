import { codeOnTint, codeToken, isCodeTokenName } from "@/components/gelatin/styles/code-palette";
import { tv } from "@/components/gelatin/styles/tv";
import type { HighlightRenderNode } from "@tanstack/highlight/core";
import { Fragment } from "react";

const codeWord = tv({
  base: "rounded-[3px] bg-foreground/10 text-inherit shadow-[0_0_0_2px_color-mix(in_oklab,var(--color-foreground)_10%,transparent)] radius-picked:rounded-sm",
  extend: codeOnTint,
});

type CodeTokensProps = {
  nodes: ReadonlyArray<HighlightRenderNode>;
};

function textLength(node: HighlightRenderNode): number {
  return node.type === "text"
    ? node.value.length
    : node.children.reduce((sum, child) => {
        return sum + textLength(child);
      }, 0);
}

function tokenName(classNames: ReadonlyArray<string>) {
  const name = classNames
    .find((className) => {
      return className !== "th-token";
    })
    ?.replace(/^th-/u, "");
  return name !== undefined && isCodeTokenName(name) ? name : undefined;
}

export function CodeTokens({ nodes }: CodeTokensProps) {
  let offset = 0;
  return nodes.map((node) => {
    const key = offset;
    offset += textLength(node);
    if (node.type === "text") {
      return <Fragment key={key}>{node.value}</Fragment>;
    }
    if (node.data?.word !== undefined) {
      return (
        <mark key={key} data-slot="code-word" className={codeWord()}>
          <CodeTokens nodes={node.children} />
        </mark>
      );
    }
    const name = tokenName(node.classNames);
    return (
      <span
        key={key}
        data-token={name}
        className={name === undefined ? undefined : codeToken({ token: name })}
      >
        <CodeTokens nodes={node.children} />
      </span>
    );
  });
}
