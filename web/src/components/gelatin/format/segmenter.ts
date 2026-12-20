const segmenters = new Map<string, Intl.Segmenter>();

export function segmenterFor(
  locale: string | undefined,
  granularity: Intl.SegmenterOptions["granularity"] = "grapheme",
): Intl.Segmenter {
  const key = `${locale ?? ""}|${granularity ?? "grapheme"}`;
  let segmenter = segmenters.get(key);
  if (segmenter === undefined) {
    segmenter = new Intl.Segmenter(locale, { granularity });
    segmenters.set(key, segmenter);
  }
  return segmenter;
}
