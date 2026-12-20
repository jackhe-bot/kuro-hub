export function afterPaint(job: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const frame = requestAnimationFrame(() => {
    timer = setTimeout(job, 0);
  });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

export function nextPaint(signal?: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal?.aborted === true) {
      return;
    }
    if (document.visibilityState === "hidden") {
      resolve();
      return;
    }
    const cancel = afterPaint(resolve);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}
