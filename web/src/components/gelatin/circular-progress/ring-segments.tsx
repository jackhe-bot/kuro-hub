"use client";

import { useTrackSegments } from "@/components/gelatin/hooks/use-track-segments";
import { useRef } from "react";

type RingSegmentsProps = Readonly<{
  paths: readonly string[];
  percent: number | null;
  animated: boolean;
}>;

export function RingSegments({ paths, percent, animated }: RingSegmentsProps) {
  const ref = useRef<SVGGElement>(null);
  useTrackSegments(ref, percent === null ? null : percent / 100, paths.length);
  return (
    <g ref={ref}>
      {paths.map((path) => {
        return (
          <path
            key={path}
            d={path}
            strokeLinecap="round"
            data-segment-fill=""
            className={
              animated
                ? "opacity-0 transition-opacity duration-(--duration-fade) ease-(--ease-fade) data-filled:opacity-100"
                : "opacity-0 transition-none duration-(--duration-fade) ease-(--ease-fade) data-filled:opacity-100"
            }
          />
        );
      })}
    </g>
  );
}
