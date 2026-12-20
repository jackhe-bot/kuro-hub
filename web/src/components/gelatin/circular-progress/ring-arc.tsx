"use client";

import { domAnimation, LazyMotion, m, useTransform } from "motion/react";

import { useRing } from "./ring-context";
import { ringDash } from "./ring-geometry";

export function RingArc() {
  const ring = useRing();
  const dash = useTransform(ring.share, (share) => {
    return ringDash(ring.geometry, share * 100);
  });
  const strokeDasharray = useTransform(dash, (value) => {
    return value.strokeDasharray;
  });
  const strokeDashoffset = useTransform(dash, (value) => {
    return value.strokeDashoffset;
  });
  const strokeLinecap = useTransform(dash, (value) => {
    return value.strokeLinecap;
  });
  const opacity = useTransform(dash, (value) => {
    return value.opacity;
  });
  return (
    <LazyMotion features={domAnimation}>
      <m.path
        d={ring.geometry.path}
        style={{ strokeDasharray, strokeDashoffset, strokeLinecap, opacity }}
      />
    </LazyMotion>
  );
}
