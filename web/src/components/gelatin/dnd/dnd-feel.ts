export type DndTiming = Readonly<{ duration: number; easing: string }>;

export type DndScrollFeel = Readonly<{
  threshold: number;
  acceleration: number;
  interval: number;
  order: "inner" | "outer";
  ramp?: number;
}>;

export type DndFeel = Readonly<{
  sort: DndTiming;
  drop: DndTiming;
  keyboard: DndTiming;
  distance: number;
  holdDelay: number;
  holdTolerance: number;
  handleAtOnce: boolean;
  scroll: DndScrollFeel;
}>;

const STRONG_EASE_OUT = "cubic-bezier(0.25, 1, 0.5, 1)";

export const DND_FEELS = {
  "dnd-kit": {
    sort: { duration: 250, easing: STRONG_EASE_OUT },
    drop: { duration: 250, easing: "ease" },
    keyboard: { duration: 250, easing: STRONG_EASE_OUT },
    distance: 5,
    holdDelay: 200,
    holdTolerance: 10,
    handleAtOnce: true,
    scroll: { threshold: 0.2, acceleration: 25, interval: 1000 / 60, order: "inner" },
  },
  "dnd-kit-v6": {
    sort: { duration: 200, easing: "ease" },
    drop: { duration: 250, easing: "ease" },
    keyboard: { duration: 250, easing: "ease" },
    distance: 0,
    holdDelay: 0,
    holdTolerance: 0,
    handleAtOnce: true,
    scroll: { threshold: 0.2, acceleration: 10, interval: 5, order: "outer" },
  },
} as const satisfies Record<string, DndFeel>;

export type DndFeelName = keyof typeof DND_FEELS;
