export function crossedLock(
  before: readonly string[],
  next: readonly string[],
  locked: readonly string[],
) {
  if (locked.length === 0) {
    return undefined;
  }
  const pinned = new Set(locked);
  const at = new Map(
    next.map((key, index) => {
      return [key, index] as const;
    }),
  );
  return before.find((key, index) => {
    return pinned.has(key) && at.get(key) !== index;
  });
}

export function moveRange(order: readonly string[], key: string, locked: readonly string[]) {
  const index = order.indexOf(key);
  const pinned = new Set(locked);
  let first = 0;
  let last = order.length - 1;
  for (const [place, item] of order.entries()) {
    if (!pinned.has(item)) {
      continue;
    }
    if (place < index) {
      first = place + 1;
    } else if (place > index) {
      last = place - 1;
      break;
    }
  }
  return { index, first, last };
}
