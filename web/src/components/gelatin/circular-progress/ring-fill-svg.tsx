"use client";

import { cn } from "@/components/gelatin/styles/cn";
import { tv } from "@/components/gelatin/styles/tv";
import type { ReactNode, ComponentProps } from "react";

import { circularRing } from "./circular-progress-variants";
import { useRing } from "./ring-context";

const ringFillSvg = tv({
  variants: {
    spin: {
      turn: "in-data-indeterminate:animate-spin",
      pulse: "in-data-indeterminate:animate-pulse",
      none: "",
    },
  },
});

type RingFillSvgProps = Omit<ComponentProps<"svg">, "children"> &
  Readonly<{
    children: ReactNode;
  }>;

export function RingFillSvg({ children, className, ...props }: RingFillSvgProps) {
  const ring = useRing();
  const spin = ring.segments ? "none" : ring.variant === "full" ? "turn" : "pulse";
  return (
    <svg
      aria-hidden
      data-slot="circular-ring-fill"
      viewBox={`0 0 ${ring.geometry.box} ${ring.geometry.height}`}
      strokeWidth={ring.geometry.stroke}
      className={cn(
        circularRing({ variant: ring.variant }).svg({
          className: ringFillSvg({ spin }),
        }),
        className,
      )}
      {...props}
    >
      {children}
    </svg>
  );
}
