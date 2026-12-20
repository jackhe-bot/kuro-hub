import type { CodeBlockNumbers } from "./code-block-lines";

type CodeBlockLineNumbersProps = {
  number: number;
  cells: CodeBlockNumbers[number] | undefined;
  show: boolean;
  columns: number;
  className: string;
};

export function CodeBlockLineNumbers({
  number,
  cells,
  show,
  columns,
  className,
}: CodeBlockLineNumbersProps) {
  if (cells === undefined) {
    return show ? (
      <span data-slot="code-block-line-number" aria-hidden className={className}>
        {number}
      </span>
    ) : null;
  }
  return (
    <>
      <span data-slot="code-block-line-number" aria-hidden className={className}>
        {cells[0]}
      </span>
      {columns > 1 ? (
        <span data-slot="code-block-line-number" aria-hidden className={className}>
          {cells[1]}
        </span>
      ) : null}
    </>
  );
}
