export type ObserveDomWatch = Readonly<{
  attributes?: readonly string[];
  children?: boolean;
  text?: boolean;
  subtree?: boolean;
  oldValue?: boolean;
}>;

export function observeDom(
  element: Node,
  watch: ObserveDomWatch,
  onChange: (records: MutationRecord[]) => void,
) {
  const view = element.ownerDocument?.defaultView ?? globalThis;
  const Observer = "MutationObserver" in view ? view.MutationObserver : MutationObserver;
  const observer = new Observer(onChange);
  const init: MutationObserverInit = {
    childList: watch.children === true,
    characterData: watch.text === true,
    subtree: watch.subtree === true,
  };
  if (watch.attributes !== undefined) {
    init.attributeFilter = [...watch.attributes];
    init.attributeOldValue = watch.oldValue === true;
  }
  observer.observe(element, init);
  return () => {
    observer.disconnect();
  };
}
