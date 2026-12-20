import { useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { pauseOffScreen } from "@/components/gelatin/styles/pause-off-screen";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { CircleNotchIcon } from "@phosphor-icons/react/ssr";
import { mergeProps, type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { spinnerMessages } from "./spinner-messages";

const SPOKES = [0, 1, 2, 3, 4, 5, 6, 7];

const spinner = tv({
  slots: {
    root: "group/spinner relative inline-flex shrink-0",
    ring: "size-full animate-spin [animation-duration:750ms] group-data-paused/spinner:[animation-play-state:paused]",
    spoke: "absolute inset-0",
    bar: "absolute top-0 left-1/2 h-[30%] w-[11%] -translate-x-1/2 animate-spinner-spoke rounded-full bg-current group-data-paused/spinner:[animation-play-state:paused]",
  },
  variants: {
    size: {
      sm: { root: "size-3" },
      default: { root: "size-4" },
      lg: { root: "size-6" },
    },
  },
  defaultVariants: { size: "default" },
});

type SpinnerProps = PartProps<"output"> & {
  appearance?: Appearance;
  size?: "sm" | "default" | "lg";
};

export function Spinner({
  appearance: appearanceProp,
  size = "default",
  className: classNameProp,
  render,
  ...props
}: SpinnerProps) {
  const className = resolveClassName(classNameProp, {});
  const appearance = useAppearance(appearanceProp);
  const messages = useMessages("spinner", spinnerMessages);
  const slots = spinner({ size });
  return renderElement(
    "output",
    {
      "aria-label": messages.label,
      "data-slot": "spinner",
      "data-appearance": appearance,
      "data-size": size,
      className: slots.root({ className }),
      ...mergeProps({ ref: pauseOffScreen }, props),
      children:
        appearance === "native" ? (
          SPOKES.map((turn) => {
            return (
              <span
                key={turn}
                aria-hidden
                className={slots.spoke()}
                style={{ rotate: `${turn * 45}deg` }}
              >
                <span
                  className={slots.bar()}
                  style={{ animationDelay: `${((turn - SPOKES.length) * 0.8) / SPOKES.length}s` }}
                />
              </span>
            );
          })
        ) : (
          <CircleNotchIcon aria-hidden className={slots.ring()} />
        ),
    },
    render,
  );
}
