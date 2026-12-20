import type { SidebarPreference } from "./sidebar-context";

export function bindSidebarMoving(root: HTMLElement, preference: SidebarPreference) {
  root.dataset.shownState = preference.get().value;
  return preference.subscribe(({ value }) => {
    const gap = root.querySelector<HTMLElement>("[data-slot=sidebar-gap]");
    const previous = root.dataset.shownState;
    root.dataset.shownState = value;
    if (gap === null || previous === value) {
      return;
    }
    const page = root.ownerDocument;
    const held = root.contains(page.activeElement) ? page.activeElement : null;
    root.dataset.moving = "";
    const settle = () => {
      delete root.dataset.moving;
      if (held instanceof HTMLElement && held.checkVisibility({ visibilityProperty: true })) {
        return;
      }
      if (held !== null && (page.activeElement === page.body || page.activeElement === held)) {
        root
          .closest("[data-slot=sidebar-wrapper]")
          ?.querySelector<HTMLElement>("[data-sidebar=trigger]")
          ?.focus();
      }
    };
    requestAnimationFrame(() => {
      const width = gap.getAnimations().find((animation) => {
        return animation instanceof CSSTransition && animation.transitionProperty === "width";
      });
      if (width === undefined) {
        settle();
        return;
      }
      width.finished.then(settle, (cause: unknown) => {
        if (!(cause instanceof DOMException && cause.name === "AbortError")) {
          reportError(cause);
        }
      });
    });
  });
}
