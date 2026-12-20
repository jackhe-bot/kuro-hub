export const MINUS = "−";

const RTL_MARK = /^[\u200F\u061C]/u;

export function minusParts<Part extends { type: string; value: string }>(
  parts: readonly Part[],
): Part[] {
  const rtl = RTL_MARK.test(parts[0]?.value ?? "");
  return parts.map((part) => {
    if (part.type === "minusSign") {
      return { ...part, value: part.value.replace("-", MINUS) };
    }
    return rtl && part.type === "currency" ? { ...part, value: `\u2068${part.value}\u2069` } : part;
  });
}

export function partsText(parts: readonly { value: string }[]): string {
  let text = "";
  for (const part of parts) {
    text += part.value;
  }
  return text;
}

export function minusText(formatter: Intl.NumberFormat, value: number | bigint): string {
  if (value < 0 && formatter.resolvedOptions().signDisplay === "auto") {
    const zero = formatter.format(0);
    if (formatter.format(-value) === zero) {
      return zero;
    }
  }
  const text = formatter.format(value);
  return text.includes("-") || RTL_MARK.test(text)
    ? partsText(minusParts(formatter.formatToParts(value)))
    : text;
}
