import { clamp } from "@ui-sdk/core/number";
import { createStore, type ReadonlyAtom } from "@xstate/store";

import {
  cellRuns,
  cellsOf,
  middleCopyShift,
  nextPosition,
  type RollingCell,
  type RollingTrend,
  STRIP_LINES,
  STRIP_REST,
} from "./rolling-number-cells";
import { type DigitClock, type Pace, paceOf, rollClockOf } from "./rolling-number-motion";

export type RollingNumberSource = ReadonlyAtom<number | bigint>;

export type RollingMotion = "panel" | "bounce" | "counter";
type Snap = "never" | "fast" | "always";

export type RollingOptions = Readonly<{
  trend: RollingTrend;
  snap: Snap;
  stagger: number;
  motion: RollingMotion;
}>;

export type RollingFormat = Readonly<{
  format: Intl.NumberFormat;
  glyphs: readonly string[];
}>;

export type RollingLayout = Readonly<{
  key: string;
  glyphs: readonly string[];
  before: readonly RollingCell[];
  number: readonly RollingCell[];
  after: readonly RollingCell[];
  entering: ReadonlySet<string>;
}>;

export type DigitRoll = Readonly<{
  digit: number;
  glyph: string;
  from: number;
  to: number;
  start: number;
  clock: DigitClock;
}>;

type RollingContext = Readonly<
  RollingFormat & {
    value: number | bigint;
    options: RollingOptions;
    cells: readonly RollingCell[];
    layout: RollingLayout;
    rolls: Readonly<Record<string, DigitRoll>>;
    direction: "up" | "down";
    pace: Pace;
    snapped: boolean;
  }
>;

function layoutKeyOf(cells: readonly RollingCell[], glyphs: readonly string[]) {
  let key = glyphs.join("");
  for (const cell of cells) {
    key += cell.digit === null ? `|${cell.key}=${cell.text}` : `|${cell.key}`;
  }
  return key;
}

function enteringOf(
  last: readonly RollingCell[],
  cells: readonly RollingCell[],
): ReadonlySet<string> {
  const known = new Set(
    last.map((cell) => {
      return cell.key;
    }),
  );
  return new Set(
    cells.flatMap((cell) => {
      return known.has(cell.key) ? [] : [cell.key];
    }),
  );
}

function restOn(digit: number, glyph: string, at: number, clock: DigitClock): DigitRoll {
  const line = STRIP_REST + digit;
  return { digit, glyph, from: line, to: line, start: at, clock };
}

function lineAt(roll: DigitRoll, at: number): number {
  if (roll.from === roll.to) {
    return roll.to;
  }
  const progress = clamp((at - roll.start) / roll.clock.duration, 0, 1);
  return roll.from + (roll.to - roll.from) * roll.clock.curve(progress);
}

function rollTo(
  roll: DigitRoll,
  digit: number,
  glyph: string,
  move: Readonly<{
    at: number;
    start: number;
    turn: "up" | "down" | "shortest";
    snapped: boolean;
    clock: DigitClock;
  }>,
): DigitRoll {
  if (move.snapped) {
    return restOn(digit, glyph, move.at, move.clock);
  }
  const line = lineAt(roll, move.at);
  const shift = middleCopyShift(line);
  const from = line - shift;
  const to = nextPosition(from, digit, move.turn);
  if (to < 0 || to >= STRIP_LINES || to === from) {
    return restOn(digit, glyph, move.at, move.clock);
  }
  return { digit, glyph, from, to, start: move.start, clock: move.clock };
}

function rollsOf(
  context: RollingContext,
  cells: readonly RollingCell[],
  glyphs: readonly string[],
  move: Readonly<{
    at: number;
    turn: "up" | "down" | "shortest";
    snapped: boolean;
    counter: boolean;
  }>,
  options: RollingOptions,
) {
  const clock = rollClockOf(options.motion);
  const rolls: Record<string, DigitRoll> = {};
  let rank = 0;
  const next = (roll: DigitRoll, digit: number, glyph: string) => {
    const made = rollTo(roll, digit, glyph, {
      ...move,
      clock,
      start: move.at + rank * options.stagger,
    });
    if (made.from !== made.to) {
      rank += 1;
    }
    return made;
  };
  for (let index = cells.length - 1; index >= 0; index -= 1) {
    const cell = cells[index];
    if (cell === undefined || cell.digit === null) {
      continue;
    }
    const glyph = glyphs[cell.digit] ?? cell.text;
    const known = context.rolls[cell.key];
    if (known === undefined) {
      const enters = move.counter && !move.snapped;
      rolls[cell.key] = enters
        ? next(restOn(0, glyphs[0] ?? "0", move.at, clock), cell.digit, glyph)
        : restOn(cell.digit, glyph, move.at, clock);
    } else {
      rolls[cell.key] =
        known.digit === cell.digit && known.glyph === glyph
          ? known
          : next(known, cell.digit, glyph);
    }
  }
  const keys = new Set(
    cells.map((cell) => {
      return cell.key;
    }),
  );
  for (let index = context.cells.length - 1; index >= 0; index -= 1) {
    const cell = context.cells[index];
    const known = cell === undefined ? undefined : context.rolls[cell.key];
    if (cell === undefined || known === undefined || keys.has(cell.key)) {
      continue;
    }
    rolls[cell.key] =
      move.counter && !move.snapped && known.digit !== 0 ? next(known, 0, glyphs[0] ?? "0") : known;
  }
  return rolls;
}

function changeTo(
  context: RollingContext,
  value: number | bigint,
  { format, glyphs }: RollingFormat,
  options: RollingOptions,
  at: number,
): RollingContext {
  const sameFormat = format === context.format && glyphs === context.glyphs;
  const sameValue = Object.is(value, context.value);
  const sameOptions =
    options === context.options ||
    (options.trend === context.options.trend &&
      options.snap === context.options.snap &&
      options.stagger === context.options.stagger &&
      options.motion === context.options.motion);
  if (sameFormat && sameValue && sameOptions) {
    return context;
  }
  const cells =
    sameFormat && sameValue ? context.cells : cellsOf(format.formatToParts(value), glyphs);
  const key = layoutKeyOf(cells, glyphs);
  const layout =
    key === context.layout.key
      ? context.layout
      : { key, glyphs, ...cellRuns(cells), entering: enteringOf(context.cells, cells) };
  let { direction } = context;
  if (!sameValue) {
    const size = value < 0 ? -value : value;
    const lastSize = context.value < 0 ? -context.value : context.value;
    direction = size > lastSize || (size === lastSize && value > context.value) ? "up" : "down";
  }
  const pace = paceOf(context.pace, value, options.snap, at);
  const snapped = options.snap !== "never" && pace.snapped;
  const rolls = rollsOf(
    context,
    cells,
    glyphs,
    {
      at,
      turn: options.trend === "auto" ? direction : options.trend,
      snapped,
      counter: options.motion === "counter",
    },
    options,
  );
  return {
    value,
    format,
    glyphs,
    options: sameOptions ? context.options : options,
    cells,
    layout,
    rolls,
    direction,
    pace,
    snapped,
  };
}

function restingRolls(
  cells: readonly RollingCell[],
  glyphs: readonly string[],
  at: number,
  clock: DigitClock,
) {
  const rolls: Record<string, DigitRoll> = {};
  for (const cell of cells) {
    if (cell.digit !== null) {
      rolls[cell.key] = restOn(cell.digit, glyphs[cell.digit] ?? cell.text, at, clock);
    }
  }
  return rolls;
}

function jumpTo(context: RollingContext, value: number | bigint, at: number): RollingContext {
  const { format, glyphs, options } = context;
  const cells = cellsOf(format.formatToParts(value), glyphs);
  const key = layoutKeyOf(cells, glyphs);
  return {
    ...context,
    value,
    cells,
    layout:
      key === context.layout.key
        ? context.layout
        : { key, glyphs, ...cellRuns(cells), entering: new Set() },
    rolls: restingRolls(cells, glyphs, at, rollClockOf(options.motion)),
    pace: { value, at: Number.NEGATIVE_INFINITY, snapped: false },
    snapped: key === context.layout.key ? context.snapped : true,
  };
}

function firstContext(
  value: number | bigint,
  rollingFormat: RollingFormat,
  options: RollingOptions,
): RollingContext {
  const { format, glyphs } = rollingFormat;
  const cells = cellsOf(format.formatToParts(value), glyphs);
  const rolls = restingRolls(cells, glyphs, 0, rollClockOf(options.motion));
  return {
    value,
    format,
    glyphs,
    options,
    cells,
    layout: { key: layoutKeyOf(cells, glyphs), glyphs, ...cellRuns(cells), entering: new Set() },
    rolls,
    direction: "up",
    pace: { value, at: Number.NEGATIVE_INFINITY, snapped: false },
    snapped: false,
  };
}

export function createRollingStore(
  value: number | bigint,
  rollingFormat: RollingFormat,
  options: RollingOptions,
) {
  return createStore({
    context: firstContext(value, rollingFormat, options),
    on: {
      changed: (context: RollingContext, event: { value: number | bigint; at: number }) => {
        return changeTo(context, event.value, context, context.options, event.at);
      },
      jumped: (context: RollingContext, event: { value: number | bigint; at: number }) => {
        return jumpTo(context, event.value, event.at);
      },
      synced: (
        context: RollingContext,
        event: RollingFormat & { value: number | bigint; options: RollingOptions; at: number },
      ) => {
        return changeTo(context, event.value, event, event.options, event.at);
      },
    },
  });
}

export type RollingStore = ReturnType<typeof createRollingStore>;
