"use client";

import { cancelFrame, frame, type FrameData } from "motion";
import { useEffect, useEffectEvent, useState } from "react";

import { useTimeout } from "./use-timeout";

export type StreamReveal = "word" | "paragraph" | "off";

export const STREAM_PACE = {
  wordMs: 16,
  drainMs: 300,
  endDrainMs: 200,
  rateSmoothMs: 120,
  maxCharsPerFrame: 120,
  maxBacklogWords: 2000,
  tailQuietMs: 150,
} as const;

type PaceStep = Readonly<{ shown: number; rate: number; carry: number }>;

const BREAK_AFTER = /[\s　-ヿ㐀-鿿豈-﫿＀-￯]/u;

function isBreak(char: string | undefined) {
  return char !== undefined && BREAK_AFTER.test(char);
}

const FENCE_LINE = /^\s*(?:```|~~~)/u;

function lastWordEnd(text: string) {
  for (let index = text.length; index > 0; index -= 1) {
    if (isBreak(text[index - 1])) {
      return index;
    }
  }
  return 0;
}

function lastBlockEnd(text: string) {
  let end = 0;
  let inFence = false;
  let lineStart = 0;
  while (lineStart < text.length) {
    const newline = text.indexOf("\n", lineStart);
    if (newline === -1) {
      break;
    }
    const line = text.slice(lineStart, newline);
    if (FENCE_LINE.test(line)) {
      inFence = !inFence;
    } else if (!inFence && line.trim() === "" && lineStart > 0) {
      end = newline + 1;
    }
    lineStart = newline + 1;
  }
  return end;
}

function revealLimit(text: string, streaming: boolean, reveal: StreamReveal, tailQuiet: boolean) {
  if (!streaming || reveal === "off") {
    return text.length;
  }
  if (reveal === "paragraph") {
    return lastBlockEnd(text);
  }
  return tailQuiet ? text.length : lastWordEnd(text);
}

function wordEndFrom(text: string, from: number, limit: number) {
  let index = from;
  while (index < limit && !isBreak(text[index - 1])) {
    index += 1;
  }
  return Math.min(index, limit);
}

function wordsBetween(text: string, from: number, limit: number) {
  let words = 0;
  for (
    let index = from;
    index < limit && words < STREAM_PACE.maxBacklogWords;
    index = wordEndFrom(text, index + 1, limit)
  ) {
    words += 1;
  }
  return words;
}

function stepPace(
  step: PaceStep,
  input: Readonly<{ text: string; limit: number; streaming: boolean; reveal: StreamReveal }>,
  deltaMs: number,
): PaceStep {
  const { text, limit, streaming, reveal } = input;
  if (step.shown >= limit) {
    return { shown: Math.min(step.shown, limit), rate: step.rate, carry: 0 };
  }
  if (reveal !== "word") {
    return { shown: limit, rate: 0, carry: 0 };
  }
  const backlog = wordsBetween(text, step.shown, limit);
  const drainMs = streaming ? STREAM_PACE.drainMs : STREAM_PACE.endDrainMs;
  const floor = 1 / STREAM_PACE.wordMs;
  const target = Math.max(floor, backlog / drainMs);
  const smoothing = 1 - Math.exp((-deltaMs / 1000) * (1000 / STREAM_PACE.rateSmoothMs));
  const rate = Math.max(floor, step.rate + (target - step.rate) * smoothing);
  const budget = step.carry + rate * deltaMs;
  const count = Math.min(Math.floor(budget), backlog);
  const { shown: from } = step;
  let shown = from;
  for (let word = 0; word < count && shown - from < STREAM_PACE.maxCharsPerFrame; word += 1) {
    shown = wordEndFrom(text, shown + 1, limit);
  }
  return { shown, rate, carry: shown >= limit ? 0 : Math.min(budget - count, 1) };
}

export type StreamPace = Readonly<{
  text: string;
  caughtUp: boolean;
}>;

export function useStreamPace(
  text: string,
  { streaming, reveal = "word" }: Readonly<{ streaming: boolean; reveal?: StreamReveal }>,
): StreamPace {
  const [shownLength, setShownLength] = useState(text.length);
  const [quietLength, setQuietLength] = useState(text.length);
  if (text.length < shownLength) {
    setShownLength(text.length);
  }
  useTimeout(
    (length) => {
      setQuietLength(length);
    },
    STREAM_PACE.tailQuietMs,
    text.length,
  );
  const shown = Math.min(shownLength, text.length);
  const tailQuiet = quietLength === text.length;
  const limit = revealLimit(text, streaming, reveal, tailQuiet);
  const behind = shown < limit;
  const readInput = useEffectEvent(() => {
    return { text, streaming, reveal, shown, tailQuiet };
  });
  useEffect(() => {
    if (!behind) {
      return undefined;
    }
    let step: PaceStep = { shown: readInput().shown, rate: 0, carry: 0 };
    const tick = ({ delta }: FrameData) => {
      const input = readInput();
      const target = revealLimit(input.text, input.streaming, input.reveal, input.tailQuiet);
      const next = stepPace(step, { ...input, limit: target }, delta);
      if (next.shown !== step.shown) {
        setShownLength(next.shown);
      }
      step = next;
    };
    frame.update(tick, true);
    return () => {
      cancelFrame(tick);
    };
  }, [behind]);
  return { text: text.slice(0, shown), caughtUp: !behind };
}
