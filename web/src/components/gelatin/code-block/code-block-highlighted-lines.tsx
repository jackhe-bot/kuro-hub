import type { HighlightRenderNode } from "@tanstack/highlight/core";

import { CodeBlockHighlightedLine } from "./code-block-highlighted-line";
import type { CodeBlockNumbers } from "./code-block-lines";

type CodeBlockHighlightedLinesProps = {
  nodes: ReadonlyArray<HighlightRenderNode>;
  startLine: number;
  showNumbers: boolean;
  numbers: CodeBlockNumbers | undefined;
  numberColumns: number;
  hasSigns: boolean;
  prompt: string | undefined;
};

export function CodeBlockHighlightedLines({
  nodes,
  startLine,
  showNumbers,
  numbers,
  numberColumns,
  hasSigns,
  prompt,
}: CodeBlockHighlightedLinesProps) {
  let index = -1;
  return nodes.map((node) => {
    if (node.type === "text") {
      return node.value;
    }
    index += 1;
    const number = startLine + index;
    return (
      <CodeBlockHighlightedLine
        key={number}
        node={node}
        number={number}
        numberCells={numbers?.[index]}
        numberColumns={numberColumns}
        showNumber={showNumbers}
        signs={hasSigns}
        prompt={prompt}
      />
    );
  });
}
