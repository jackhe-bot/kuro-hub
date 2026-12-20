"use client";

import { RingArc } from "./ring-arc";
import { useRing } from "./ring-context";
import { INDETERMINATE_PERCENT, ringDash } from "./ring-geometry";
import { RingSegments } from "./ring-segments";

type RingFillProps = Readonly<{
  percent: number | null;
}>;

export function RingFill({ percent }: RingFillProps) {
  const ring = useRing();
  if (ring.segments) {
    return <RingSegments paths={ring.segments} percent={percent} animated={ring.animated} />;
  }
  if (percent === null) {
    return <path d={ring.geometry.path} style={ringDash(ring.geometry, INDETERMINATE_PERCENT)} />;
  }
  return <RingArc />;
}
