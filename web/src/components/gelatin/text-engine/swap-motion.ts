import {
  type Bezier,
  cssEase,
  type MotionTokens,
  readMotionTokens,
} from "@/components/gelatin/styles/motion-tokens";
import { clamp } from "@ui-sdk/core/number";
import { animate, type ValueAnimationTransition } from "motion";

import { TEXT_STAGGER, staggerTimes } from "./text-stagger";

export type SwapKeyframes = Readonly<{
  opacity?: readonly number[];
  transform?: readonly string[];
  filter?: readonly string[];
}>;

type SwapClock = Omit<ValueAnimationTransition, "delay"> & { delay?: number };

export type SwapTiming = SwapClock & {
  opacity?: SwapClock;
  transform?: SwapClock;
  filter?: SwapClock;
};

const SWAP_PROPERTIES = ["opacity", "transform", "filter"] as const;

export type TextMotion = Readonly<{
  keyframes: SwapKeyframes;
  timing?: SwapTiming;
}>;

export type SwapRun = TextMotion &
  Readonly<{
    delays?: readonly number[];
  }>;

export function playSwap(
  elements: readonly HTMLElement[],
  { keyframes, timing, delays }: SwapRun,
  { clear, tokens: known }: Readonly<{ clear: boolean; tokens?: MotionTokens }>,
): Promise<void> {
  const [first] = elements;
  if (first === undefined) {
    return Promise.resolve();
  }
  const tokens = known ?? readMotionTokens(first);
  const moved = SWAP_PROPERTIES.filter((property) => {
    return keyframes[property] !== undefined;
  });
  const { delay: wait = 0, ...options } = timing ?? {};
  const native = nativeClock(keyframes, timing);
  if (native !== null) {
    return playNative(elements, keyframes, moved, {
      duration: (native.duration ?? tokens.reveal) * 1000,
      easing: cssEase(native.ease ?? tokens.easePanel),
      delays: elements.map((_, index) => {
        return (wait + (delays?.[index] ?? 0)) * 1000;
      }),
      clear,
    });
  }
  for (const element of elements) {
    for (const property of moved) {
      element.style.setProperty(property, String(keyframes[property]?.[0] ?? ""));
    }
  }
  const frames = {
    ...(keyframes.opacity === undefined ? {} : { opacity: [...keyframes.opacity] }),
    ...(keyframes.transform === undefined ? {} : { transform: [...keyframes.transform] }),
    ...(keyframes.filter === undefined ? {} : { filter: [...keyframes.filter] }),
  };
  const run = animate([...elements], frames, {
    duration: tokens.reveal,
    ease: tokens.easePanel,
    ...options,
    delay: (index: number) => {
      return wait + (delays?.[index] ?? 0);
    },
  });
  return run.finished.then(() => {
    if (!clear) {
      return undefined;
    }
    return new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        for (const element of elements) {
          for (const property of moved) {
            element.style.removeProperty(property);
          }
        }
        resolve();
      });
    });
  });
}

function nativeClock(keyframes: SwapKeyframes, timing: SwapTiming | undefined) {
  const lists = SWAP_PROPERTIES.flatMap((property) => {
    return keyframes[property] === undefined ? [] : [keyframes[property]];
  });
  if (
    lists.some((list) => {
      return list.length !== 2;
    })
  ) {
    return null;
  }
  const { opacity, transform, filter, type, times, ease, duration } = timing ?? {};
  if (opacity !== undefined || transform !== undefined || filter !== undefined) {
    return null;
  }
  if (type !== undefined || times !== undefined || (ease !== undefined && !isBezier(ease))) {
    return null;
  }
  return { duration, ease };
}

function isBezier(ease: SwapClock["ease"]): ease is Bezier {
  return Array.isArray(ease) && ease.length === 4 && ease.every(Number.isFinite);
}

function playNative(
  elements: readonly HTMLElement[],
  keyframes: SwapKeyframes,
  moved: readonly (typeof SWAP_PROPERTIES)[number][],
  {
    duration,
    easing,
    delays,
    clear,
  }: Readonly<{ duration: number; easing: string; delays: readonly number[]; clear: boolean }>,
): Promise<void> {
  const frames = [0, 1].map((index) => {
    const frame: Keyframe = {};
    for (const property of moved) {
      frame[property] = String(keyframes[property]?.[index] ?? "");
    }
    return frame;
  });
  const runs = elements.map((element, index) => {
    const run = element.animate(frames, {
      duration,
      easing,
      delay: delays[index] ?? 0,
      fill: clear ? "backwards" : "both",
    });
    return run.finished.then(
      () => {
        return undefined;
      },
      () => {
        return undefined;
      },
    );
  });
  return Promise.all(runs).then(() => {
    return undefined;
  });
}

export function swapDelays(count: number, step: number, interval: number, reveal: number) {
  const spread =
    interval > 0 ? clamp(interval / 2 - reveal, 0, TEXT_STAGGER.spread) : TEXT_STAGGER.spread;
  return staggerTimes(count, "start", { step, spread });
}
