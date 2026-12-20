"use client";

import { MOTION_TOKENS } from "@/components/gelatin/styles/motion-tokens";
import { AnimatePresence, domAnimation, LazyMotion, m } from "motion/react";
import type { ReactNode } from "react";

import { generatedAvatarImage } from "./generated-avatar-variants";

type GeneratedAvatarFrameProps = {
  className?: string;
  faceKey: string | null;
  delay?: number;
  children: ReactNode;
};

export function GeneratedAvatarFrame({
  faceKey,
  delay = 0,
  className,
  children,
}: GeneratedAvatarFrameProps) {
  const slots = generatedAvatarImage();
  return (
    <LazyMotion features={domAnimation}>
      <AnimatePresence initial={false}>
        {faceKey === null ? null : (
          <m.span
            key={faceKey}
            data-slot="generated-avatar-image"
            className={slots.face({ className })}
            initial={{ opacity: 0, transform: "scale(0.92)" }}
            animate={{
              opacity: 1,
              transform: "scale(1)",
              transition: {
                duration: MOTION_TOKENS.fade,
                ease: MOTION_TOKENS.easeStandard,
                delay: delay / 1000,
              },
            }}
            exit={{
              opacity: 0,
              transform: "scale(0.96)",
              transition: { duration: MOTION_TOKENS.fadeExit, ease: MOTION_TOKENS.easeStandard },
            }}
          >
            {children}
          </m.span>
        )}
      </AnimatePresence>
    </LazyMotion>
  );
}
