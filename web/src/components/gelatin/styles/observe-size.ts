type Box = ResizeObserverBoxOptions;
type Listener = (entries: ResizeObserverEntry[]) => void;
interface Watcher {
  onResize: Listener;
}

interface Group {
  observer: ResizeObserver;
  targets: Map<Element, Map<Watcher, string>>;
}

const groups = new WeakMap<object, Map<Box, Group>>();

function sizeKey(entry: ResizeObserverEntry, box: Box) {
  const sizes =
    box === "border-box"
      ? entry.borderBoxSize
      : box === "device-pixel-content-box"
        ? entry.devicePixelContentBoxSize
        : entry.contentBoxSize;
  const [size] = sizes;
  if (size === undefined) {
    return `${String(entry.contentRect.width)}x${String(entry.contentRect.height)}`;
  }
  return `${String(size.inlineSize)}x${String(size.blockSize)}`;
}

function groupFor(element: Element, box: Box) {
  const view = element.ownerDocument.defaultView ?? globalThis;
  let boxes = groups.get(view);
  if (boxes === undefined) {
    boxes = new Map();
    groups.set(view, boxes);
  }
  let group = boxes.get(box);
  if (group === undefined) {
    const targets = new Map<Element, Map<Watcher, string>>();
    const Observer = "ResizeObserver" in view ? view.ResizeObserver : ResizeObserver;
    const observer = new Observer((entries) => {
      const heard = new Map<Watcher, ResizeObserverEntry[]>();
      for (const entry of entries) {
        const listeners = targets.get(entry.target);
        if (listeners === undefined) {
          continue;
        }
        const key = sizeKey(entry, box);
        for (const [watcher, last] of listeners) {
          if (last === key) {
            continue;
          }
          listeners.set(watcher, key);
          heard.set(watcher, [...(heard.get(watcher) ?? []), entry]);
        }
      }
      for (const [watcher, list] of heard) {
        try {
          watcher.onResize(list);
        } catch (cause) {
          reportError(cause);
        }
      }
    });
    group = { observer, targets };
    boxes.set(box, group);
  }
  return group;
}

export type SizeObserver = Pick<ResizeObserver, "observe" | "unobserve" | "disconnect">;

export function createSizeObserver(onResize: Listener): SizeObserver {
  const self: Watcher = { onResize };
  const watched = new Map<Element, Group>();
  const watch = (element: Element, box: Box | null) => {
    const before = watched.get(element);
    if (before !== undefined) {
      watched.delete(element);
      const listeners = before.targets.get(element);
      listeners?.delete(self);
      if (listeners?.size === 0) {
        before.targets.delete(element);
        before.observer.unobserve(element);
      }
    }
    if (box === null) {
      return;
    }
    const group = groupFor(element, box);
    const listeners = group.targets.get(element) ?? new Map<Watcher, string>();
    listeners.set(self, "");
    group.targets.set(element, listeners);
    watched.set(element, group);
    group.observer.observe(element, { box });
  };
  return {
    observe(element: Element, options?: ResizeObserverOptions) {
      watch(element, options?.box ?? "content-box");
    },
    unobserve(element: Element) {
      watch(element, null);
    },
    disconnect() {
      for (const element of watched.keys()) {
        watch(element, null);
      }
    },
  };
}

export function observeSize(element: Element, onResize: Listener, options?: ResizeObserverOptions) {
  const observer = createSizeObserver(onResize);
  observer.observe(element, options);
  return observer.disconnect;
}
