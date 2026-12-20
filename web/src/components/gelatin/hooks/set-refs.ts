import type { Ref } from "react";

type AnyRef<T extends Element> = Ref<T> | ((node: T | null) => void) | undefined;

function setOne<T extends Element>(ref: AnyRef<T>, node: T): () => void {
  if (typeof ref === "function") {
    const cleanup: (() => void) | void = ref(node);
    return (
      cleanup ??
      (() => {
        ref(null);
      })
    );
  }
  if (ref !== null && ref !== undefined) {
    ref.current = node;
    return () => {
      clearOne(ref);
    };
  }
  return () => {};
}

function clearOne<T extends Element>(ref: AnyRef<T>) {
  if (typeof ref === "function") {
    ref(null);
  } else if (ref !== null && ref !== undefined) {
    ref.current = null;
  }
}

export function setRefs<T extends Element>(
  node: T | null,
  ...refs: readonly AnyRef<T>[]
): () => void {
  if (node === null) {
    for (const ref of refs) {
      clearOne(ref);
    }
    return () => {};
  }
  const cleanups = refs.map((ref) => {
    return setOne(ref, node);
  });
  return () => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}
