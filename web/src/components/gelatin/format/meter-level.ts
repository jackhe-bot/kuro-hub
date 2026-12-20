import { clamp } from "@ui-sdk/core/number";

export function meterLevel(
  value: number,
  range: Readonly<{
    min: number;
    max: number;
    low: number | undefined;
    high: number | undefined;
    optimum: number | undefined;
  }>,
) {
  if (range.low === undefined && range.high === undefined) {
    return null;
  }
  const within = (number: number) => {
    return clamp(number, range.min, range.max);
  };
  const low = within(range.low ?? range.min);
  const high = Math.max(low, within(range.high ?? range.max));
  const best = within(range.optimum ?? (range.min + range.max) / 2);
  const region = (number: number) => {
    return number < low ? 0 : number > high ? 2 : 1;
  };
  const distance = Math.abs(
    region(Number.isFinite(value) ? within(value) : range.min) - region(best),
  );
  return distance === 0 ? "optimum" : distance === 1 ? "suboptimum" : "critical";
}

export type MeterLevel = NonNullable<ReturnType<typeof meterLevel>>;

export const LEVEL_TONES = {
  optimum: "default",
  suboptimum: "warning",
  critical: "destructive",
} as const satisfies Record<MeterLevel, string>;
