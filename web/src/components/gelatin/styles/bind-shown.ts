import { createAtom, createSourceAtom } from "@xstate/store";

import { observeScreen } from "./observe-screen";
import { isPageVisible, watchPageVisibility } from "./page-visibility";

export function bindShown(el: Element, onChange: (shown: boolean) => void) {
  const doc = el.ownerDocument;
  const onScreen = createAtom(false);
  const visible = createSourceAtom({
    getSnapshot: () => {
      return isPageVisible(doc);
    },
    subscribe: (notify) => {
      return watchPageVisibility(doc, notify);
    },
  });
  const shown = createAtom(() => {
    return onScreen.get() && visible.get();
  });
  const heard = shown.subscribe(onChange);
  const stop = observeScreen(el, (next) => {
    onScreen.set(next);
  });
  return () => {
    stop();
    heard.unsubscribe();
  };
}
