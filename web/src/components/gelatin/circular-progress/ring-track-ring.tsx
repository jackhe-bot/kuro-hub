"use client";

import type { ComponentProps } from "react";

import { circularRing } from "./circular-progress-variants";
import { useRing } from "./ring-context";

type RingTrackRingProps = Omit<ComponentProps<"svg">, "children">;

export function RingTrackRing({ className, ...props }: RingTrackRingProps) {
  const ring = useRing();
  const slots = circularRing({
    size: ring.size,
    variant: ring.variant,
    appearance: ring.appearance,
    tone: ring.tone,
  });
  const paths = ring.segments ?? [ring.geometry.path];
  return (
    <svg
      aria-hidden
      data-slot="circular-ring-track"
      viewBox={`0 0 ${ring.geometry.box} ${ring.geometry.height}`}
      strokeWidth={ring.geometry.stroke}
      className={slots.svg({ className })}
      {...props}
    >
      {paths.map((path) => {
        return <path key={path} d={path} strokeLinecap="round" className={slots.trackRing()} />;
      })}
    </svg>
  );
}
