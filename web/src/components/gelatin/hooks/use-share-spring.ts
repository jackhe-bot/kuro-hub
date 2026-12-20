"use client";

import { spring } from "@/components/gelatin/styles/motion-tokens";
import { animate, cancelFrame, frame, type MotionValue, motionValue } from "motion/react";
import { useLayoutEffect, useState } from "react";

import { useStopOnUnmount } from "./use-stop-on-unmount";

const SHARE_REST = { restDelta: 0.0003, restSpeed: 0.003 } as const;

type ShareSpringOptions = Readonly<{
  instant?: boolean;
  startSpeed?: number;
}>;

export function useShareSpring(
  target: number,
  { instant = false, startSpeed = 0 }: ShareSpringOptions = {},
): MotionValue<number> {
  const [share] = useState(() => {
    return motionValue(target);
  });
  useLayoutEffect(() => {
    if (instant) {
      share.jump(target);
      return undefined;
    }
    if (share.get() === target && !share.isAnimating()) {
      return undefined;
    }
    const start = frame.update(() => {
      const moving = share.getVelocity();
      animate(share, target, {
        ...spring("chartUpdate"),
        ...SHARE_REST,
        velocity: moving === 0 ? (target - share.get()) * startSpeed : moving,
      });
    });
    return () => {
      cancelFrame(start);
    };
  }, [share, target, instant, startSpeed]);
  useStopOnUnmount(() => {
    share.stop();
  });
  return share;
}
