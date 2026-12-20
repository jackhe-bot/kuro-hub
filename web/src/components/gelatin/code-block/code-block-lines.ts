import type { HighlightDecoration } from "@tanstack/highlight/core";

export type CodeBlockLines = number | readonly [start: number, end: number];

function rangeOf(lines: CodeBlockLines): readonly [number, number] {
  return typeof lines === "number" ? [lines, lines] : lines;
}

export type CodeBlockMark = "highlight" | "inserted" | "deleted" | "error" | "warning";

export function lineDecorations(
  code: string,
  {
    marks,
    focus,
    words,
    ranges,
    startLine = 1,
  }: {
    marks?: ReadonlyArray<{ lines: CodeBlockLines; mark: CodeBlockMark }>;
    focus?: ReadonlyArray<CodeBlockLines>;
    words?: ReadonlyArray<string>;
    ranges?: ReadonlyArray<readonly [start: number, end: number]>;
    startLine?: number;
  },
): Array<HighlightDecoration> {
  const shift = (lines: CodeBlockLines): readonly [number, number] => {
    const [from, to] = rangeOf(lines);
    return [from - startLine + 1, to - startLine + 1];
  };
  const decorations: Array<HighlightDecoration> = [];
  for (const entry of marks ?? []) {
    decorations.push({ lines: shift(entry.lines), data: { mark: entry.mark } });
  }
  for (const lines of focus ?? []) {
    decorations.push({ lines: shift(lines), data: { focus: true } });
  }
  for (const [start, end] of ranges ?? []) {
    const from = Math.max(0, Math.min(start, code.length));
    const to = Math.max(from, Math.min(end, code.length));
    if (to > from) {
      decorations.push({ range: [from, to], data: { word: true } });
    }
  }
  for (const word of words ?? []) {
    if (word === "") {
      continue;
    }
    for (
      let start = code.indexOf(word);
      start !== -1;
      start = code.indexOf(word, start + word.length)
    ) {
      decorations.push({ range: [start, start + word.length], data: { word: true } });
    }
  }
  return decorations;
}

const MARKS: ReadonlyMap<string, CodeBlockMark> = new Map(
  (["highlight", "inserted", "deleted", "error", "warning"] as const).map((mark) => {
    return [mark, mark];
  }),
);

export function markOf(value: string | undefined): CodeBlockMark | undefined {
  return value === undefined ? undefined : MARKS.get(value);
}

export type CodeBlockNumbers = ReadonlyArray<ReadonlyArray<number | undefined>>;

export function widestNumber(startLine: number, lineCount: number, numbers?: CodeBlockNumbers) {
  let widest = startLine + lineCount - 1;
  for (const columns of numbers ?? []) {
    for (const column of columns) {
      widest = Math.max(widest, column ?? 0);
    }
  }
  return widest;
}

export function markForLine(
  marks: ReadonlyArray<{ lines: CodeBlockLines; mark: CodeBlockMark }> | undefined,
  number: number,
): CodeBlockMark | undefined {
  let found: CodeBlockMark | undefined;
  for (const entry of marks ?? []) {
    const [from, to] = rangeOf(entry.lines);
    if (number >= from && number <= to) {
      found = entry.mark;
    }
  }
  return found;
}
