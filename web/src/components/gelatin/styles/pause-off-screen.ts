import { bindShown } from "./bind-shown";

export function pauseOffScreen(el: Element | null) {
  if (el === null) {
    return undefined;
  }
  el.toggleAttribute("data-paused", true);
  return bindShown(el, (shown) => {
    el.toggleAttribute("data-paused", !shown);
  });
}
