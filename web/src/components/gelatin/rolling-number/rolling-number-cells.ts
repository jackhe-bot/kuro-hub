import { numberFormatter, wrap } from "@ui-sdk/core/number";

export type RollingTrend = "auto" | "up" | "down" | "shortest";

export type RollingCell = { key: string; digit: number | null; text: string };

export type RollingCellRuns = {
  before: RollingCell[];
  number: RollingCell[];
  after: RollingCell[];
};

const STRIP_COPIES = 5;
export const STRIP_LINES = STRIP_COPIES * 10;
export const STRIP_REST = 20;

function wrapDigit(value: number): number {
  return wrap(value, 0, 10);
}

export function restPosition(position: number): number {
  return STRIP_REST + wrapDigit(position);
}

export function nextPosition(
  position: number,
  digit: number,
  direction: "up" | "down" | "shortest",
): number {
  const forward = wrapDigit(digit - position);
  const back = wrapDigit(position - digit);
  if (direction === "up" || (direction === "shortest" && forward <= back)) {
    return position + forward;
  }
  return position - back;
}

export function middleCopyShift(line: number): number {
  return Math.round((line - (STRIP_REST + 4.5)) / 10) * 10;
}

export function stripOffset(line: number): string {
  return `translateY(${String((-line / STRIP_LINES) * 100)}%)`;
}

export function stripText(glyphs: readonly string[]): string {
  return Array.from({ length: STRIP_COPIES }, () => {
    return glyphs.join("\n");
  }).join("\n");
}

export function cellsOf(parts: Intl.NumberFormatPart[], glyphs: readonly string[]): RollingCell[] {
  let integer = 0;
  for (const part of parts) {
    if (part.type === "integer") {
      integer += part.value.length;
    }
  }
  let fraction = 0;
  let seenDigit = false;
  const counts = new Map<string, number>();
  const cells: RollingCell[] = [];
  for (const part of parts) {
    if (part.type === "integer" || part.type === "fraction") {
      seenDigit = true;
      for (let index = 0; index < part.value.length; index += 1) {
        const text = part.value.charAt(index);
        let key: string;
        if (part.type === "integer") {
          integer -= 1;
          key = `i${String(integer)}`;
        } else {
          key = `f${String(fraction)}`;
          fraction += 1;
        }
        const digit = glyphs.indexOf(text);
        cells.push({ key, digit: digit === -1 ? null : digit, text });
      }
      continue;
    }
    if (part.type === "group") {
      cells.push({ key: `g${String(integer)}`, digit: null, text: part.value });
      continue;
    }
    const base = `${seenDigit ? "post" : "pre"}-${part.type}`;
    const count = counts.get(base) ?? 0;
    counts.set(base, count + 1);
    cells.push({ key: `${base}-${String(count)}`, digit: null, text: part.value });
  }
  return cells;
}

export function cellRuns(cells: readonly RollingCell[]): RollingCellRuns {
  const first = cells.findIndex((cell) => {
    return /^[if]\d/u.test(cell.key);
  });
  if (first === -1) {
    return { before: [...cells], number: [], after: [] };
  }
  const last = cells.findLastIndex((cell) => {
    return /^[if]\d/u.test(cell.key);
  });
  return {
    before: cells.slice(0, first),
    number: cells.slice(first, last + 1),
    after: cells.slice(last + 1),
  };
}

export function digitGlyphs(formatter: Intl.NumberFormat, locale: string | undefined): string[] {
  const { numberingSystem } = formatter.resolvedOptions();
  const digits = numberFormatter(locale, { numberingSystem, useGrouping: false });
  return Array.from({ length: 10 }, (_, digit) => {
    return digits.format(digit);
  });
}
