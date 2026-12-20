"use client";

type DndCopyProps<Key> = Readonly<{
  active: Key;
  copy: (host: HTMLElement, key: Key) => (() => void) | undefined;
  className?: string;
}>;

export function DndCopy<Key>({ active, copy, className = "contents" }: DndCopyProps<Key>) {
  return (
    <span
      className={className}
      ref={(el) => {
        return el === null ? undefined : copy(el, active);
      }}
    />
  );
}
