import { CodeTokens } from "@/components/gelatin/code/code-tokens";
import type { HighlightElementNode } from "@tanstack/highlight/core";

import { CodeBlockLine } from "./code-block-line";
import { type CodeBlockNumbers, markOf } from "./code-block-lines";

type CodeBlockHighlightedLineProps = {
  node: HighlightElementNode;
  number: number;
  numberCells: CodeBlockNumbers[number] | undefined;
  numberColumns: number;
  showNumber: boolean;
  signs: boolean;
  prompt: string | undefined;
};

export const CodeBlockHighlightedLine = function CodeBlockHighlightedLine({
  node,
  number,
  numberCells,
  numberColumns,
  showNumber,
  signs,
  prompt,
}: CodeBlockHighlightedLineProps) {
  return (
    <CodeBlockLine
      mark={markOf(node.data?.mark)}
      focused={node.data?.focus !== undefined}
      number={number}
      numberCells={numberCells}
      numberColumns={numberColumns}
      showNumber={showNumber}
      signs={signs}
      prompt={prompt}
    >
      <CodeTokens nodes={node.children} />
    </CodeBlockLine>
  );
};
