import { stripOffset } from "./rolling-number-cells";
import { COUNTER_CLOCK, counterBlur } from "./rolling-number-motion";
import type { DigitRoll } from "./rolling-number-store";

export type DigitParts = Readonly<{ column: HTMLElement; strip: HTMLElement; text: Text }>;

function land({ column, text }: DigitParts, glyph: string) {
  if (column.dataset.rolling !== undefined) {
    delete column.dataset.rolling;
  }
  if (text.data !== glyph) {
    text.data = glyph;
  }
}

export function playRoll(roll: DigitRoll, parts: DigitParts, running: readonly Animation[]) {
  for (const animation of running) {
    animation.cancel();
  }
  if (roll.from === roll.to) {
    land(parts, roll.glyph);
    return [];
  }
  const { column, strip } = parts;
  const timing = {
    duration: roll.clock.duration,
    delay: roll.start - performance.now(),
    fill: "both",
  } as const;
  const animations = [
    strip.animate(
      { transform: [stripOffset(roll.from), stripOffset(roll.to)] },
      { ...timing, easing: roll.clock.easing },
    ),
  ];
  const blur = roll.clock === COUNTER_CLOCK ? counterBlur(roll.to - roll.from) : null;
  if (blur !== null) {
    animations.push(
      strip.animate(
        { filter: [...blur.filter], offset: [...blur.times] },
        { ...timing, easing: "linear" },
      ),
    );
  }
  if (column.dataset.rolling === undefined) {
    column.dataset.rolling = "";
  }
  const [roller] = animations;
  if (roller !== undefined) {
    roller.onfinish = () => {
      for (const animation of animations) {
        animation.cancel();
      }
      land(parts, roll.glyph);
    };
  }
  return animations;
}
