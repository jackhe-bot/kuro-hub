import { observeDom } from "./observe-dom";

type PageWatch = { stop: () => void; listeners: Set<() => void> };

const watches = new WeakMap<Document, PageWatch>();

export function watchPageLanguage(node: Node, onChange: () => void) {
  const page = node.ownerDocument ?? (node instanceof Document ? node : null);
  if (page === null) {
    return () => {};
  }
  let watch = watches.get(page);
  if (watch === undefined) {
    const listeners = new Set<() => void>();
    const stop = observeDom(
      page.documentElement,
      { attributes: ["lang", "dir"], subtree: true },
      () => {
        for (const listener of listeners) {
          listener();
        }
      },
    );
    watch = { stop, listeners };
    watches.set(page, watch);
  }
  const current = watch;
  current.listeners.add(onChange);
  return () => {
    current.listeners.delete(onChange);
    if (current.listeners.size === 0) {
      current.stop();
      watches.delete(page);
    }
  };
}
