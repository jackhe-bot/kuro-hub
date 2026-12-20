import { CodeBlockLine } from "./code-block-line";
import type { CodeBlockMark, CodeBlockNumbers } from "./code-block-lines";

type CodeBlockPlainLineProps = {
  text: string;
  mark: CodeBlockMark | undefined;
  number: number;
  numberCells: CodeBlockNumbers[number] | undefined;
  numberColumns: number;
  showNumber: boolean;
  signs: boolean;
  prompt: string | undefined;
};

export const CodeBlockPlainLine = function CodeBlockPlainLine({
  text,
  ...line
}: CodeBlockPlainLineProps) {
  return (
    <>
      <CodeBlockLine {...line}>{text}</CodeBlockLine>
      {"\n"}
    </>
  );
};
