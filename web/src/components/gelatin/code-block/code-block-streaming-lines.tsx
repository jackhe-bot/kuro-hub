"use client";

import { useState } from "react";

import { CodeBlockChunk } from "./code-block-chunk";
import { CodeBlockLine } from "./code-block-line";
import type { CodeBlockMark, CodeBlockNumbers } from "./code-block-lines";
import { CodeBlockPlainLine } from "./code-block-plain-line";
import { nextStreamTail, type StreamTail } from "./code-block-stream-tail";

type CodeBlockStreamingLinesProps = {
  code: string;
  startLine: number;
  markOfLine: (number: number) => CodeBlockMark | undefined;
  numbers: CodeBlockNumbers | undefined;
  numberColumns: number;
  showNumbers: boolean;
  signs: boolean;
  prompt: string | undefined;
};

export function CodeBlockStreamingLines({
  code,
  startLine,
  markOfLine,
  numbers,
  numberColumns,
  showNumbers,
  signs,
  prompt,
}: CodeBlockStreamingLinesProps) {
  const lines = code.split("\n");
  const lastIndex = lines.length - 1;
  const last = lines[lastIndex] ?? "";
  const [tail, setTail] = useState<StreamTail>({
    line: lastIndex,
    length: last.length,
    starts: [],
  });
  const current = nextStreamTail(tail, lastIndex, last.length);
  if (current !== tail) {
    setTail(current);
  }
  const settledEnd = current.starts[0] ?? last.length;
  const lastNumber = startLine + lastIndex;
  return (
    <>
      {lines.slice(0, lastIndex).map((text, index) => {
        const number = startLine + index;
        return (
          <CodeBlockPlainLine
            key={number}
            text={text}
            mark={markOfLine(number)}
            number={number}
            numberCells={numbers?.[index]}
            numberColumns={numberColumns}
            showNumber={showNumbers}
            signs={signs}
            prompt={prompt}
          />
        );
      })}
      <CodeBlockLine
        mark={markOfLine(lastNumber)}
        number={lastNumber}
        numberCells={numbers?.[lastIndex]}
        numberColumns={numberColumns}
        showNumber={showNumbers}
        signs={signs}
        prompt={prompt}
        last
      >
        {last.slice(0, settledEnd)}
        {current.starts.map((start, index) => {
          return (
            <CodeBlockChunk
              key={start}
              text={last.slice(start, current.starts[index + 1] ?? last.length)}
            />
          );
        })}
      </CodeBlockLine>
    </>
  );
}
