import { numberFormatter, roundTo } from "@ui-sdk/core/number";

import { minusText } from "./minus";

export type ByteBase = 1000 | 1024;

const SI = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte", "petabyte"] as const;
const IEC = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"] as const;
const IEC_LONG = ["byte", "kibibyte", "mebibyte", "gibibyte", "tebibyte", "pebibyte"] as const;

const UNIT_SPACE = " ";

export type BytesOptions = {
  base?: ByteBase;
  length?: "short" | "long";
  signDisplay?: Intl.NumberFormatOptions["signDisplay"];
};

function digitsAt(size: number, step: number): 0 | 1 {
  return step === 0 || Math.abs(size) >= 10 ? 0 : 1;
}

export function byteStep(bytes: number, base: ByteBase = 1000): number {
  let step = 0;
  let size = Math.abs(bytes);
  while (step < SI.length - 1 && roundTo(size, digitsAt(size, step)) >= 1000) {
    size /= base;
    step += 1;
  }
  return step;
}

export function bytesNumberAt(
  bytes: number,
  step: number,
  locale: string,
  { base = 1000, signDisplay }: BytesOptions = {},
): string {
  const size = bytes / base ** step;
  return minusText(
    numberFormatter(locale, {
      maximumFractionDigits: digitsAt(size, step),
      ...(signDisplay === undefined ? {} : { signDisplay }),
    }),
    size,
  );
}

function iecSuffix(size: number, step: number, locale: string, length: "short" | "long") {
  if (length === "long" && locale.toLowerCase().startsWith("en")) {
    const name = IEC_LONG[step] ?? "byte";
    const one = new Intl.PluralRules(locale, {
      maximumFractionDigits: digitsAt(size, step),
    }).select(size);
    return ` ${name}${one === "one" ? "" : "s"}`;
  }
  return `${UNIT_SPACE}${IEC[step] ?? "B"}`;
}

export function formatBytesAt(
  bytes: number,
  step: number,
  locale: string,
  options: BytesOptions = {},
): string {
  const { base = 1000, length = "short", signDisplay } = options;
  const size = bytes / base ** step;
  if (base === 1000 || step === 0) {
    return minusText(
      numberFormatter(locale, {
        style: "unit",
        unit: SI[step] ?? "byte",
        unitDisplay: step === 0 ? "long" : length,
        maximumFractionDigits: digitsAt(size, step),
        ...(signDisplay === undefined ? {} : { signDisplay }),
      }),
      size,
    );
  }
  return `${bytesNumberAt(bytes, step, locale, options)}${iecSuffix(size, step, locale, length)}`;
}

export function formatBytes(bytes: number, locale: string, options: BytesOptions = {}): string {
  return formatBytesAt(bytes, byteStep(bytes, options.base), locale, options);
}

export function formatExactBytes(bytes: number, locale: string): string {
  return minusText(
    numberFormatter(locale, { style: "unit", unit: "byte", unitDisplay: "long" }),
    bytes,
  );
}

export type BytesRoll = { value: number; format: Intl.NumberFormatOptions; suffix: string };

export function bytesRoll(bytes: number, locale: string, options: BytesOptions = {}): BytesRoll {
  const { base = 1000, length = "short", signDisplay } = options;
  const step = byteStep(bytes, base);
  const size = bytes / base ** step;
  const sign = signDisplay === undefined ? {} : { signDisplay };
  if (base === 1000 || step === 0) {
    return {
      value: size,
      format: {
        style: "unit",
        unit: SI[step] ?? "byte",
        unitDisplay: step === 0 ? "long" : length,
        maximumFractionDigits: digitsAt(size, step),
        ...sign,
      },
      suffix: "",
    };
  }
  return {
    value: size,
    format: { maximumFractionDigits: digitsAt(size, step), ...sign },
    suffix: iecSuffix(size, step, locale, length),
  };
}

export function usedBytes(parts: readonly Readonly<{ bytes: number }>[]): number {
  return parts.reduce((sum, part) => {
    return sum + Math.max(0, part.bytes);
  }, 0);
}

function usedRounding(
  used: number,
  total: number,
  step: number,
  base: ByteBase,
): Intl.NumberFormatOptions {
  const usedSize = Math.abs(used) / base ** step;
  const totalSize = Math.abs(total) / base ** step;
  const digits = digitsAt(usedSize, step);
  const roundsToTotal = roundTo(usedSize, digits) >= roundTo(totalSize, digitsAt(totalSize, step));
  return used < total && roundsToTotal
    ? { maximumFractionDigits: 1, roundingMode: "trunc" }
    : { maximumFractionDigits: digits };
}

export function formatBytesUsed(
  used: number,
  total: number,
  locale: string,
  options: BytesOptions = {},
): string {
  const { base = 1000, length = "short", signDisplay } = options;
  const step = byteStep(used, base);
  if (step === 0 || step !== byteStep(total, base) || base !== 1000) {
    return formatBytes(used, locale, options);
  }
  return minusText(
    numberFormatter(locale, {
      style: "unit",
      unit: SI[step] ?? "byte",
      unitDisplay: length,
      ...usedRounding(used, total, step, base),
      ...(signDisplay === undefined ? {} : { signDisplay }),
    }),
    used / base ** step,
  );
}

export function formatBytesOf(
  used: number,
  total: number,
  locale: string,
  of: string,
  options: BytesOptions = {},
): string {
  const base = options.base ?? 1000;
  const step = byteStep(total, base);
  if (step > 0 && (used === 0 || byteStep(used, base) === step)) {
    const usedText = minusText(
      numberFormatter(locale, {
        ...usedRounding(used, total, step, base),
        ...(options.signDisplay === undefined ? {} : { signDisplay: options.signDisplay }),
      }),
      used / base ** step,
    );
    return `${usedText} ${of} ${formatBytesAt(total, step, locale, options)}`;
  }
  return `${formatBytes(used, locale, options)} ${of} ${formatBytes(total, locale, options)}`;
}
