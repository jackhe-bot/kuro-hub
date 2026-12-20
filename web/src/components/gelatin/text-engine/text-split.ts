import { segmenterFor } from "@/components/gelatin/format/segmenter";

export const TEXT_SPLIT_BY = ["grapheme", "word", "line"] as const;
export type TextSplitBy = (typeof TEXT_SPLIT_BY)[number];

export type TextPiece = Readonly<{ key: string; text: string }>;

export type TextWord = Readonly<{
  key: string;
  text: string;
  isSpace: boolean;
  pieces: readonly TextPiece[];
  start: number;
}>;

const JOINING_SCRIPT =
  /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Adlam}]/u;

export function joinsLetters(text: string) {
  return JOINING_SCRIPT.test(text);
}

export function graphemes(text: string, locale?: string) {
  return Array.from(segmenterFor(locale, "grapheme").segment(text), (part) => {
    return part.segment;
  });
}

export function textPieceSize(text: string, by: TextSplitBy, maxGraphemes = 120) {
  if (by === "grapheme" && !joinsLetters(text) && text.length <= maxGraphemes) {
    return "grapheme";
  }
  return "word";
}

export function splitText(text: string, size: "grapheme" | "word", locale: string | undefined) {
  const words: Array<{ text: string; isSpace: boolean }> = [];
  for (const { segment, isWordLike } of segmenterFor(locale, "word").segment(text)) {
    const isSpace = segment.trim() === "";
    const last = words.at(-1);
    if (!isSpace && isWordLike !== true && last !== undefined && !last.isSpace) {
      last.text += segment;
    } else if (isSpace && last?.isSpace === true) {
      last.text += segment;
    } else {
      words.push({ text: segment, isSpace });
    }
  }
  const counts = new Map<string, number>();
  let pieces = 0;
  const result = words.map((word): TextWord => {
    const count = counts.get(word.text) ?? 0;
    counts.set(word.text, count + 1);
    const start = pieces;
    let list: TextPiece[] = [];
    if (!word.isSpace) {
      list =
        size === "grapheme"
          ? Array.from(segmenterFor(locale, "grapheme").segment(word.text), (part, index) => {
              return { key: `${part.segment}#${String(index)}`, text: part.segment };
            })
          : [{ key: word.text, text: word.text }];
    }
    pieces += list.length;
    return {
      key: `${word.text}#${String(count)}`,
      text: word.text,
      isSpace: word.isSpace,
      pieces: list,
      start,
    };
  });
  return { words: result, pieceCount: pieces };
}

export function lineIndexes(elements: readonly Element[]): number[] {
  const line = { index: 0, top: Number.NEGATIVE_INFINITY };
  return elements.map((element) => {
    const { top, height } = element.getBoundingClientRect();
    if (line.top === Number.NEGATIVE_INFINITY) {
      line.top = top;
    } else if (top - line.top > height / 2) {
      line.index += 1;
      line.top = top;
    }
    return line.index;
  });
}

export function textPieces(text: string, size: "grapheme" | "word", locale: string | undefined) {
  const counts = new Map<string, number>();
  const pieces: TextPiece[] = [];
  const add = (piece: string) => {
    const count = counts.get(piece) ?? 0;
    counts.set(piece, count + 1);
    pieces.push({ key: `${piece}#${String(count)}`, text: piece });
  };
  for (const word of splitText(text, size, locale).words) {
    if (word.isSpace) {
      add(word.text);
    } else {
      for (const piece of word.pieces) {
        add(piece.text);
      }
    }
  }
  return pieces;
}
