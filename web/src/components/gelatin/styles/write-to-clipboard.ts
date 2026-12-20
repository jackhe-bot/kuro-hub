export async function writeToClipboard(source: string | Promise<string>): Promise<string> {
  if (!("clipboard" in navigator)) {
    throw new Error(
      "writeToClipboard: navigator.clipboard is missing. The Clipboard API needs a secure context (https or localhost).",
    );
  }
  if (typeof source === "string") {
    await navigator.clipboard.writeText(source);
    return source;
  }
  if (!("ClipboardItem" in globalThis)) {
    const text = await source;
    await navigator.clipboard.writeText(text);
    return text;
  }
  const blob = source.then((text) => {
    return new Blob([text], { type: "text/plain" });
  });
  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
  } catch (cause) {
    await source;
    throw cause;
  }
  return await source;
}

export async function writeFileToClipboard(type: string, file: Promise<Blob>): Promise<void> {
  if (!("clipboard" in navigator) || !("ClipboardItem" in globalThis)) {
    throw new Error(
      "writeFileToClipboard: navigator.clipboard.write with ClipboardItem is missing. It needs a secure context (https or localhost) and a browser that writes files.",
    );
  }
  try {
    await navigator.clipboard.write([new ClipboardItem({ [type]: file })]);
  } catch (cause) {
    await file;
    throw cause;
  }
}
