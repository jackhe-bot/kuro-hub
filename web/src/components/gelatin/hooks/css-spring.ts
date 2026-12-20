import { MOTION_SPRINGS, type MotionSpringName } from "@/components/gelatin/styles/motion-tokens";
import { spring } from "motion";

type CssSpringOptions = {
  scale?: number;
  clamp?: boolean;
};

type CssSpring = Readonly<{
  value: string;
  duration: string;
  easing: string;
}>;

function clampPoints(easing: string) {
  return easing.replace(/linear\((?<points>[^)]*)\)/u, (_match, points: string) => {
    const clamped = points.split(",").map((point) => {
      const [value = "", ...stop] = point.trim().split(" ");
      const number = Number(value);
      return [Number.isFinite(number) ? String(Math.min(1, number)) : value, ...stop].join(" ");
    });
    return `linear(${clamped.join(", ")})`;
  });
}

export function cssSpring(name: MotionSpringName, options: CssSpringOptions = {}): CssSpring {
  const { visualDuration, bounce } = MOTION_SPRINGS[name];
  const [duration = "0ms", ...rest] = spring(visualDuration * (options.scale ?? 1), bounce)
    .toString()
    .split(" ");
  const joined = rest.join(" ");
  const easing = options.clamp === true ? clampPoints(joined) : joined;
  return { value: `${duration} ${easing}`, duration, easing };
}

export type CssSpringPhysics = Readonly<{
  stiffness: number;
  damping: number;
  mass?: number;
}>;

export function cssSpringOf(physics: CssSpringPhysics): CssSpring {
  const generator = spring({
    stiffness: Math.max(1, physics.stiffness),
    damping: Math.max(0, physics.damping),
    mass: Math.max(0.01, physics.mass ?? 1),
    keyframes: [0, 1],
  });
  const [duration = "0ms", ...rest] = generator.toString().split(" ");
  const easing = rest.join(" ");
  return { value: `${duration} ${easing}`, duration, easing };
}
