import { cssEase, ms, readMotionTokens } from "./motion-tokens";

export function rejectNudge(
  element: HTMLElement | null,
  { distance = 2 }: { distance?: number } = {},
) {
  if (element === null) {
    return;
  }
  const { indicator, easePanel } = readMotionTokens(element);
  const step = `${String(distance)}px`;
  element.animate(
    { translate: ["0", step, `-${step}`, "0"] },
    { duration: ms(indicator), easing: cssEase(easePanel) },
  );
}
