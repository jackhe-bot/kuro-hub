import type { ComponentProps, ReactNode } from "react";

import { CodeBlockLineNumbers } from "./code-block-line-numbers";
import type { CodeBlockMark, CodeBlockNumbers } from "./code-block-lines";
import { codeBlockLine } from "./code-block-variants";

const SIGNS = { inserted: "+", deleted: "−" } as const;

type CodeBlockLineProps = Omit<ComponentProps<"span">, "children" | "ref"> & {
  mark?: CodeBlockMark;
  number: number;
  numberCells?: CodeBlockNumbers[number];
  numberColumns?: number;
  showNumber?: boolean;
  signs?: boolean;
  focused?: boolean;
  prompt?: string;
  last?: boolean;
  children?: ReactNode;
};

export function CodeBlockLine({
  mark,
  number,
  numberCells,
  numberColumns,
  showNumber = true,
  signs = false,
  focused = false,
  prompt,
  last = false,
  className,
  children,
  ...props
}: CodeBlockLineProps) {
  const slots = codeBlockLine({ mark: mark ?? "none", focused });
  const sign = mark === "inserted" || mark === "deleted" ? mark : undefined;
  const Tag = sign === "inserted" ? "ins" : sign === "deleted" ? "del" : "span";
  return (
    <Tag
      data-part="code-block-line"
      data-line={number}
      data-mark={mark}
      data-focus={focused ? "" : undefined}
      data-last={last ? "" : undefined}
      className={slots.line({ className })}
      {...props}
    >
      <CodeBlockLineNumbers
        number={number}
        cells={numberCells}
        show={showNumber}
        columns={numberColumns ?? numberCells?.length ?? 1}
        className={slots.number()}
      />
      {signs ? (
        <span aria-hidden className={slots.sign()}>
          {sign === undefined ? " " : SIGNS[sign]}
        </span>
      ) : null}
      <span className={slots.code()}>
        {prompt === undefined ? null : (
          <span
            aria-hidden
            data-prompt={`${prompt} `}
            className={slots.prompt({ className: "before:content-[attr(data-prompt)]" })}
          />
        )}
        {children}
      </span>
    </Tag>
  );
}
