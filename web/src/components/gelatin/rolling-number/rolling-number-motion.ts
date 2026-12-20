import { cssSpring } from "@/components/gelatin/hooks/css-spring";
import { MOTION_SPRINGS, MOTION_TOKENS, ms } from "@/components/gelatin/styles/motion-tokens";
import {
  cubicBezier,
  cubicBezierAsString,
  type Easing,
  generateLinearEasing,
  spring,
} from "motion";

const slide = { duration: MOTION_TOKENS.panel, ease: MOTION_TOKENS.easePanel };

export const CELL_MOTION = {
  initial: { width: 0, opacity: 0 },
  animate: {
    width: "auto",
    opacity: 1,
    transition: { width: slide, opacity: { duration: MOTION_TOKENS.fade } },
  },
} as const;

const CELL_EXIT = {
  width: 0,
  opacity: 0,
  transition: { width: slide, opacity: { duration: MOTION_TOKENS.fadeExit } },
};
const SYMBOL_EXIT = { opacity: 0, transition: { duration: MOTION_TOKENS.fadeExit } };
const SNAP_EXIT = { width: 0, opacity: 0, transition: { type: false } } as const;

export const CELL_VARIANTS = {
  exit: (snap: boolean) => {
    return snap ? SNAP_EXIT : CELL_EXIT;
  },
};

export const SYMBOL_VARIANTS = {
  exit: (snap: boolean) => {
    return snap ? SNAP_EXIT : SYMBOL_EXIT;
  },
};

export const SYMBOL_ENTER = { opacity: 1, transition: { duration: MOTION_TOKENS.fade } } as const;

export function stayOnFrameLoop() {
}

const FAST_CHANGE_MS = 80;

export type Pace = Readonly<{ value: number | bigint; at: number; snapped: boolean }>;

export function paceOf(
  pace: Pace,
  value: number | bigint,
  snap: "never" | "fast" | "always",
  at: number,
): Pace {
  if (snap === "never" || Object.is(pace.value, value)) {
    return pace;
  }
  return { value, at, snapped: snap === "always" || at - pace.at < FAST_CHANGE_MS };
}

export type DigitClock = Readonly<{
  duration: number;
  ease: Easing;
  easing: string;
  curve: (progress: number) => number;
}>;

export const DIGIT_CLOCK: DigitClock = {
  duration: ms(MOTION_TOKENS.panel),
  ease: MOTION_TOKENS.easePanel,
  easing: cubicBezierAsString(MOTION_TOKENS.easePanel),
  curve: cubicBezier(...MOTION_TOKENS.easePanel),
};

function springClock(name: "chartRoll" | "counterRoll" | "counterColumn"): DigitClock {
  const { visualDuration, bounce } = MOTION_SPRINGS[name];
  const generator = spring(visualDuration, bounce);
  const duration = Number.parseFloat(cssSpring(name).duration);
  const curve = (progress: number) => {
    return generator.next(progress * duration).value;
  };
  return { duration, ease: curve, easing: generateLinearEasing(curve, duration), curve };
}

export const BOUNCE_CLOCK: DigitClock = springClock("chartRoll");

export const COUNTER_CLOCK: DigitClock = springClock("counterRoll");
export const COLUMN_CLOCK: DigitClock = springClock("counterColumn");

export function rollClockOf(motion: "panel" | "bounce" | "counter"): DigitClock {
  if (motion === "counter") {
    return COUNTER_CLOCK;
  }
  return motion === "bounce" ? BOUNCE_CLOCK : DIGIT_CLOCK;
}

export type RollingCellMotion = Readonly<{ snap: boolean; counter: boolean }>;

const BLUR_PEAK_EM = 0.016;
const BLUR_FLOOR = 0.5;
const BLUR_STEP_MS = 1000 / 60;

function counterSpeeds(): number[] {
  const speeds: number[] = [];
  let last = COUNTER_CLOCK.curve(0);
  for (let time = BLUR_STEP_MS; time <= COUNTER_CLOCK.duration; time += BLUR_STEP_MS) {
    const line = COUNTER_CLOCK.curve(time / COUNTER_CLOCK.duration);
    speeds.push(Math.abs(line - last));
    last = line;
  }
  const peak = Math.max(...speeds);
  return speeds.map((speed) => {
    return peak > 0 ? speed / peak : 0;
  });
}

const COUNTER_SPEED: readonly number[] = counterSpeeds();

export type CounterBlur = Readonly<{ filter: readonly string[]; times: readonly number[] }>;

export function counterBlur(lines: number): CounterBlur | null {
  const filter = ["blur(0em)"];
  const times = [0];
  let blurred = false;
  for (const [index, share] of COUNTER_SPEED.entries()) {
    const strength = Math.min(1, share * Math.abs(lines));
    const on = strength >= BLUR_FLOOR;
    const time = Math.min(1, ((index + 1) * BLUR_STEP_MS) / COUNTER_CLOCK.duration);
    if (!on && blurred) {
      filter.push("blur(0em)");
      times.push(time);
      break;
    }
    blurred ||= on;
    filter.push(`blur(${on ? String(BLUR_PEAK_EM * strength) : "0"}em)`);
    times.push(time);
  }
  filter.push("blur(0em)");
  times.push(1);
  return blurred ? { filter, times } : null;
}
