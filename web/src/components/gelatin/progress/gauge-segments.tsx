"use client";

import { setRefs } from "@/components/gelatin/hooks/set-refs";
import { useTrackSegments } from "@/components/gelatin/hooks/use-track-segments";
import { useRef, type ComponentProps } from "react";

type GaugeSegmentsProps = Omit<
  ComponentProps<"span">,
  "slot" | "fraction" | "count" | "className" | "segmentClassName" | "fillClassName" | "children"
> &
  Readonly<{
    slot: string;
    fraction: number | null;
    count: number;
    className: string;
    segmentClassName: string;
    fillClassName: string;
  }>;

export function GaugeSegments({
  slot,
  fraction,
  count,
  className,
  segmentClassName,
  fillClassName,
  ref: forwardedRef,
  ...props
}: GaugeSegmentsProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const filled = useTrackSegments(ref, fraction, count);
  return (
    <span
      aria-hidden
      data-slot={`${slot}-segments`}
      className={className}
      ref={(node: HTMLSpanElement | null) => {
        return setRefs(node, ref, forwardedRef);
      }}
      {...props}
    >
      {Array.from({ length: count }, (_, index) => {
        return (
          <span key={index} data-slot={`${slot}-segment`} className={segmentClassName}>
            <span
              data-segment-fill=""
              data-filled={fraction !== null && index < filled ? "" : undefined}
              className={fillClassName}
            />
          </span>
        );
      })}
    </span>
  );
}
