import { seededRandom } from "@/components/gelatin/format/seeded-random";
import { stagger } from "motion";

export const STAGGER_ORDERS = ["start", "end", "center", "edges", "random"] as const;
export type StaggerOrder = (typeof STAGGER_ORDERS)[number];

const MOTION_FROM = {
  start: "first",
  end: "last",
  center: "center",
  edges: "edges",
} as const satisfies Record<Exclude<StaggerOrder, "random">, string>;

export const TEXT_STAGGER = { grapheme: 0.02, word: 0.05, line: 0.12, spread: 0.8 } as const;

export function staggerRanks(count: number, order: StaggerOrder, seed = 0): number[] {
  if (count <= 0) {
    return [];
  }
  if (order === "random") {
    const random = seededRandom(seed);
    const ranks = Array.from({ length: count }, (_, index) => {
      return index;
    });
    for (let index = count - 1; index > 0; index -= 1) {
      const other = Math.floor(random() * (index + 1));
      [ranks[index], ranks[other]] = [ranks[other] ?? 0, ranks[index] ?? 0];
    }
    return ranks;
  }
  const delay = stagger(1, { from: MOTION_FROM[order] });
  const distances = Array.from({ length: count }, (_, index) => {
    return delay(index, count);
  });
  const first = distances.reduce((least, distance) => {
    return Math.min(least, distance);
  }, Infinity);
  return distances.map((distance) => {
    return distance - first;
  });
}

export function staggerStep(last: number, timing: Readonly<{ step: number; spread: number }>) {
  return Math.min(timing.step, last > 0 ? timing.spread / last : 0);
}

export function staggerTimes(
  count: number,
  order: StaggerOrder,
  timing: Readonly<{ step: number; spread: number; seed?: number }>,
): number[] {
  const ranks = staggerRanks(count, order, timing.seed);
  const last = ranks.reduce((most, rank) => {
    return Math.max(most, rank);
  }, 0);
  const step = staggerStep(last, timing);
  return ranks.map((rank) => {
    return rank * step;
  });
}
