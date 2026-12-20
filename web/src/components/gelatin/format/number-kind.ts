import { numberFormatter } from "@ui-sdk/core/number";

import { type ByteBase, bytesRoll, formatBytes, formatExactBytes } from "./bytes";
import { minusParts, minusText, partsText } from "./minus";

export type NumberKind =
  | "number"
  | "compact"
  | "currency"
  | "compactCurrency"
  | "percent"
  | "change"
  | "unit"
  | "bytes"
  | "ordinal";

export type NumberKindOptions = {
  kind?: NumberKind;
  currency?: string;
  unit?: string;
  unitDisplay?: "long" | "short" | "narrow";
  compactFrom?: number;
  signDisplay?: Intl.NumberFormatOptions["signDisplay"];
  minorDigits?: "auto" | "always";
  base?: ByteBase;
  format?: Intl.NumberFormatOptions;
};

export type FormattedNumber = {
  text: string;
  full: string;
  shortened: boolean;
};

export type NumberRoll = { value: number; format: Intl.NumberFormatOptions; suffix: string };

const COMPACT_FROM = 10_000;

const THREE_DIGITS: Intl.NumberFormatOptions = {
  maximumSignificantDigits: 3,
  maximumFractionDigits: 0,
  roundingPriority: "morePrecision",
};

function threeDigitSize(value: number): number {
  const size = Math.abs(value);
  return size >= 100 ? Math.round(size) : Number(size.toPrecision(3));
}

const LADDERS: readonly (readonly (readonly [unit: string, next: number])[])[] = [
  [
    ["nanosecond", 1000],
    ["microsecond", 1000],
    ["millisecond", 1000],
    ["second", 60],
    ["minute", 60],
    ["hour", 24],
    ["day", Number.POSITIVE_INFINITY],
  ],
  [
    ["millimeter", 10],
    ["centimeter", 100],
    ["meter", 1000],
    ["kilometer", Number.POSITIVE_INFINITY],
  ],
  [
    ["milligram", 1000],
    ["gram", 1000],
    ["kilogram", Number.POSITIVE_INFINITY],
  ],
];

function unitStep(value: number, unit: string) {
  const ladder = LADDERS.find((steps) => {
    return steps.some(([name]) => {
      return name === unit;
    });
  });
  if (ladder === undefined) {
    return { unit, factor: 1, below: undefined };
  }
  let place = ladder.findIndex(([name]) => {
    return name === unit;
  });
  let factor = 1;
  let below: number | undefined;
  while (place < ladder.length - 1) {
    const next = ladder[place]?.[1] ?? Number.POSITIVE_INFINITY;
    if (threeDigitSize(value / factor) < next) {
      break;
    }
    factor *= next;
    below = next;
    place += 1;
  }
  return { unit: ladder[place]?.[0] ?? unit, factor, below };
}

function stepValue(value: number, factor: number, below: number | undefined): number {
  const scaled = value / factor;
  if (below === undefined || Math.abs(scaled) >= 1) {
    return scaled;
  }
  return threeDigitSize(scaled * below) >= below ? Math.sign(scaled) : scaled;
}

function ordinalSuffix(shown: number, locale: string): string {
  const { language } = new Intl.Locale(locale);
  if (language === "en") {
    const rule = new Intl.PluralRules(locale, { type: "ordinal" }).select(shown);
    return { one: "st", two: "nd", few: "rd", other: "th", zero: "th", many: "th" }[rule];
  }
  if (language === "fr") {
    return shown === 1 ? "er" : "e";
  }
  if (["es", "pt", "it", "gl", "ca"].includes(language)) {
    return ".º";
  }
  const dotted = [
    ["de", "da", "nb", "no", "nn", "fi", "cs", "sk", "pl", "hu", "sl", "hr", "sr", "bs"],
    ["et", "lv", "lt", "is", "tr", "fo"],
  ].flat();
  return dotted.includes(language) ? "." : "";
}

export function isCurrencyCode(code: string | undefined): boolean {
  return code === undefined || /^[A-Za-z]{3}$/u.test(code);
}

export function isNumberValue(value: number | null | undefined): value is number {
  return value !== null && value !== undefined && Number.isFinite(value);
}

type Step = {
  format: Intl.NumberFormatOptions;
  factor: number;
  below: number | undefined;
  suffix: string;
};

function plain(format: Intl.NumberFormatOptions): Step {
  return { format, factor: 1, below: undefined, suffix: "" };
}

function stepOf(value: number, locale: string, options: NumberKindOptions): Step {
  const {
    kind = "number",
    currency = "USD",
    unit = "second",
    unitDisplay = "short",
    compactFrom = COMPACT_FROM,
    signDisplay,
    minorDigits = "auto",
  } = options;
  const sign = signDisplay === undefined ? {} : { signDisplay };
  const money: Intl.NumberFormatOptions = {
    style: "currency",
    currency,
    trailingZeroDisplay: minorDigits === "always" ? "auto" : "stripIfInteger",
    ...sign,
  };
  const compact = Math.abs(value) >= compactFrom;
  switch (kind) {
    case "compact": {
      return plain(
        compact
          ? { notation: "compact", maximumSignificantDigits: 3, ...sign }
          : { maximumFractionDigits: 2, ...sign },
      );
    }
    case "currency": {
      return plain(money);
    }
    case "compactCurrency": {
      return plain(
        compact ? { ...money, notation: "compact", maximumSignificantDigits: 3 } : money,
      );
    }
    case "percent": {
      return plain({ style: "percent", maximumFractionDigits: 1, ...sign });
    }
    case "change": {
      return plain({
        style: "percent",
        maximumFractionDigits: 1,
        signDisplay: signDisplay ?? "exceptZero",
      });
    }
    case "unit": {
      const step = unitStep(value, unit);
      return {
        format: { ...THREE_DIGITS, ...sign, style: "unit", unit: step.unit, unitDisplay },
        factor: step.factor,
        below: step.below,
        suffix: "",
      };
    }
    case "bytes": {
      const roll = bytesRoll(value, locale, {
        base: options.base,
        length: unitDisplay === "long" ? "long" : "short",
        signDisplay,
      });
      return {
        format: roll.format,
        factor: value === 0 ? 1 : value / roll.value,
        below: undefined,
        suffix: roll.suffix,
      };
    }
    case "ordinal": {
      return plain({ maximumFractionDigits: 0, ...sign });
    }
    default: {
      return plain({ maximumFractionDigits: 3, ...sign });
    }
  }
}

function stepText(value: number, step: Step, locale: string, kind: NumberKind): string {
  const shown = stepValue(value, step.factor, step.below);
  const text = minusText(numberFormatter(locale, step.format), shown);
  return `${text}${step.suffix}${kind === "ordinal" ? ordinalSuffix(Math.round(Math.abs(shown)), locale) : ""}`;
}

function fullText(value: number, locale: string, options: NumberKindOptions): string {
  const { kind = "number", unit = "second", signDisplay } = options;
  const sign = signDisplay === undefined ? {} : { signDisplay };
  switch (kind) {
    case "compact": {
      return minusText(numberFormatter(locale, { maximumFractionDigits: 6, ...sign }), value);
    }
    case "compactCurrency": {
      return stepText(value, stepOf(value, locale, { ...options, kind: "currency" }), locale, kind);
    }
    case "percent":
    case "change": {
      return minusText(
        numberFormatter(locale, {
          style: "percent",
          maximumFractionDigits: 6,
          signDisplay: signDisplay ?? (kind === "change" ? "exceptZero" : "auto"),
        }),
        value,
      );
    }
    case "unit": {
      return minusText(
        numberFormatter(locale, {
          style: "unit",
          unit,
          unitDisplay: "long",
          maximumFractionDigits: 6,
          ...sign,
        }),
        value,
      );
    }
    case "bytes": {
      return formatExactBytes(value, locale);
    }
    default: {
      return stepText(value, stepOf(value, locale, options), locale, kind);
    }
  }
}

export function formatNumberKind(
  value: number,
  locale: string,
  options: NumberKindOptions = {},
): FormattedNumber {
  if (options.format !== undefined) {
    const text = minusText(numberFormatter(locale, options.format), value);
    return { text, full: text, shortened: false };
  }
  const { kind = "number" } = options;
  let text =
    kind === "bytes"
      ? formatBytes(value, locale, {
          base: options.base,
          length: options.unitDisplay === "long" ? "long" : "short",
          signDisplay: options.signDisplay,
        })
      : stepText(value, stepOf(value, locale, options), locale, kind);
  const smallest = 0.001;
  if ((kind === "percent" || kind === "change") && value !== 0 && Math.abs(value) < smallest / 2) {
    const edge = numberFormatter(locale, { style: "percent", maximumFractionDigits: 1 });
    text = value < 0 ? `>${minusText(edge, -smallest)}` : `<${edge.format(smallest)}`;
  }
  const full = fullText(value, locale, options);
  if (kind === "unit") {
    const exact = minusText(
      numberFormatter(locale, {
        style: "unit",
        unit: options.unit ?? "second",
        unitDisplay: options.unitDisplay ?? "short",
        maximumFractionDigits: 6,
        ...(options.signDisplay === undefined ? {} : { signDisplay: options.signDisplay }),
      }),
      value,
    );
    return { text, full, shortened: text !== exact };
  }
  return { text, full, shortened: text !== full && kind !== "ordinal" };
}

export function formatNumberKindRange(
  start: number,
  end: number,
  locale: string,
  options: NumberKindOptions = {},
): FormattedNumber {
  const { kind = "number" } = options;
  if (options.format !== undefined) {
    const text = partsText(
      minusParts(numberFormatter(locale, options.format).formatRangeToParts(start, end)),
    );
    return { text, full: text, shortened: false };
  }
  const larger = Math.abs(end) >= Math.abs(start) ? end : start;
  const step = stepOf(larger, locale, options);
  if (kind === "ordinal") {
    const text = `${stepText(start, step, locale, kind)}–${stepText(end, step, locale, kind)}`;
    return { text, full: text, shortened: false };
  }
  const smaller = larger === end ? start : end;
  const small = stepValue(smaller, step.factor, step.below);
  if ((kind === "unit" || kind === "bytes") && small !== 0 && Math.abs(small) < 0.1) {
    const own = (value: number) => {
      return formatNumberKind(value, locale, options);
    };
    const text = `${own(start).text} – ${own(end).text}`;
    const full = `${own(start).full} – ${own(end).full}`;
    return { text, full, shortened: text !== full };
  }
  const text = `${partsText(
    minusParts(
      numberFormatter(locale, step.format).formatRangeToParts(
        stepValue(start, step.factor, step.below),
        stepValue(end, step.factor, step.below),
      ),
    ),
  )}${step.suffix}`;
  let full = text;
  if (kind === "compact" || kind === "compactCurrency") {
    full = formatNumberKindRange(start, end, locale, {
      ...options,
      kind: kind === "compact" ? "number" : "currency",
    }).text;
  } else if (kind === "unit" || kind === "bytes") {
    full = `${fullText(start, locale, options)} – ${fullText(end, locale, options)}`;
  }
  return { text, full, shortened: text !== full };
}

export function numberKindRoll(
  value: number,
  locale: string,
  options: NumberKindOptions = {},
): NumberRoll {
  if (options.format !== undefined) {
    return { value, format: options.format, suffix: "" };
  }
  const { kind = "number" } = options;
  const step = stepOf(value, locale, options);
  const shown = stepValue(value, step.factor, step.below);
  const ending = kind === "ordinal" ? ordinalSuffix(Math.round(Math.abs(shown)), locale) : "";
  return { value: shown, format: step.format, suffix: `${step.suffix}${ending}` };
}
