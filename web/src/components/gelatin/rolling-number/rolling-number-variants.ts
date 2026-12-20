import { tv } from "@/components/gelatin/styles/tv";

export const rollingNumber = tv({
  slots: {
    root: "relative tabular-nums",
    row: "whitespace-pre",
    cell: "inline-block [clip-path:inset(0)]",
    digit:
      "group/digit relative inline-block contain-paint [clip-path:inset(0)] data-rolling:mask-y-from-80%",
    resting: "group-data-rolling/digit:text-transparent",
    strip:
      "invisible absolute inset-x-0 top-0 [transform:translateY(0)] text-center whitespace-pre group-data-rolling/digit:visible before:content-[attr(data-glyph)]",
    symbolBox: "relative inline-block [clip-path:inset(0)]",
    symbol: "inline-block",
  },
});
