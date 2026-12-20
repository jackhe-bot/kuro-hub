import { Fragment } from "react";

import { Code } from "./code";

type CodeTextProps = {
  text: string;
  size?: "default" | "xs";
};

export function CodeText({ text, size }: CodeTextProps) {
  const pieces = text.split("`");
  const closed =
    pieces.length % 2 === 1 ? pieces : [...pieces.slice(0, -2), pieces.slice(-2).join("`")];
  let offset = 0;
  return closed.map((piece, index) => {
    const key = `${String(offset)}:${piece}`;
    offset += piece.length + 1;
    return index % 2 === 1 ? (
      <Code key={key} size={size} className="wrap-anywhere">
        {piece}
      </Code>
    ) : (
      <Fragment key={key}>{piece}</Fragment>
    );
  });
}
