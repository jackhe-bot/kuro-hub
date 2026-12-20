type Listener = (onScreen: boolean) => void;
interface Watcher {
  onChange: Listener;
}

interface Target {
  watchers: Set<Watcher>;
  onScreen: boolean | undefined;
}

interface Group {
  observer: IntersectionObserver;
  targets: Map<Element, Target>;
}

const groups = new WeakMap<object, Map<string, Group>>();

function tell(watcher: Watcher, onScreen: boolean) {
  try {
    watcher.onChange(onScreen);
  } catch (cause) {
    reportError(cause);
  }
}

function groupFor(element: Element, margin: string) {
  const view = element.ownerDocument.defaultView ?? globalThis;
  let margins = groups.get(view);
  if (margins === undefined) {
    margins = new Map();
    groups.set(view, margins);
  }
  let group = margins.get(margin);
  if (group === undefined) {
    const targets = new Map<Element, Target>();
    const Observer =
      "IntersectionObserver" in view ? view.IntersectionObserver : IntersectionObserver;
    const observer = new Observer(
      (entries) => {
        const latest = new Map<Element, boolean>();
        for (const entry of entries) {
          latest.set(entry.target, entry.isIntersecting);
        }
        for (const [element_, onScreen] of latest) {
          const target = targets.get(element_);
          if (target === undefined || target.onScreen === onScreen) {
            continue;
          }
          target.onScreen = onScreen;
          for (const watcher of target.watchers) {
            tell(watcher, onScreen);
          }
        }
      },
      { rootMargin: margin },
    );
    group = { observer, targets };
    margins.set(margin, group);
  }
  return group;
}

export function observeScreen(element: Element, onChange: Listener, margin = "0px") {
  const group = groupFor(element, margin);
  const watcher: Watcher = { onChange };
  let target = group.targets.get(element);
  if (target === undefined) {
    target = { watchers: new Set(), onScreen: undefined };
    group.targets.set(element, target);
    group.observer.observe(element);
  } else if (target.onScreen !== undefined) {
    const known = target;
    queueMicrotask(() => {
      if (known.watchers.has(watcher) && known.onScreen !== undefined) {
        tell(watcher, known.onScreen);
      }
    });
  }
  target.watchers.add(watcher);
  return () => {
    const current = group.targets.get(element);
    if (current === undefined) {
      return;
    }
    current.watchers.delete(watcher);
    if (current.watchers.size === 0) {
      group.targets.delete(element);
      group.observer.unobserve(element);
    }
  };
}
