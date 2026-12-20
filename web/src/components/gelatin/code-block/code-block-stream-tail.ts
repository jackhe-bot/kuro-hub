export type StreamTail = Readonly<{ line: number; length: number; starts: ReadonlyArray<number> }>;

export function nextStreamTail(tail: StreamTail, line: number, length: number): StreamTail {
  const current = tail.line === line ? tail : { line, length: 0, starts: [] };
  if (length > current.length) {
    return { line, length, starts: [...current.starts, current.length] };
  }
  return length < current.length ? { line, length, starts: [] } : current;
}
