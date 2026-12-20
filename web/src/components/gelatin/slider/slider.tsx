import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useChoiceSize } from "@/components/gelatin/controls/use-choice-size";
import { focusRing } from "@/components/gelatin/styles/focus-ring";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import {
  Slider as SliderPrimitive,
  SliderControl,
  SliderIndicator,
  SliderThumb,
  SliderTrack,
} from "@ui-sdk/react/slider";
import type { ComponentProps, ReactNode } from "react";
import type { VariantProps } from "tailwind-variants/config";

const slider = tv({
  slots: {
    root: "relative flex w-full flex-wrap select-none data-disabled:opacity-50 data-[orientation=vertical]:h-full data-[orientation=vertical]:min-h-44 data-[orientation=vertical]:w-auto",
    control:
      "flex w-full grow cursor-pointer items-center py-2 data-disabled:cursor-not-allowed data-[orientation=vertical]:h-full data-[orientation=vertical]:w-auto data-[orientation=vertical]:flex-col data-[orientation=vertical]:px-2 data-[orientation=vertical]:py-0",
    track:
      "relative grow rounded-full bg-muted data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full",
    indicator: [
      "rounded-full data-[orientation=horizontal]:h-full data-[orientation=vertical]:w-full",
      "transition-[background-color,box-shadow] duration-(--duration-hover) ease-(--ease-hover)",
    ],
    thumb: [
      "block shrink-0 touch-none rounded-full shadow-sm ring-ring/50",
      "transition-[box-shadow,scale] duration-(--duration-press) ease-(--ease-press) hover:ring-4 data-dragging:scale-110",
      "data-disabled:pointer-events-none",
      focusRing({ className: "has-focus-visible:ring-4" }),
      "hit-area",
    ],
  },
  variants: {
    size: {
      sm: {
        track: "data-[orientation=horizontal]:h-1 data-[orientation=vertical]:w-1",
        thumb: "size-3.5",
      },
      default: {
        track: "data-[orientation=horizontal]:h-1.5 data-[orientation=vertical]:w-1.5",
        thumb: "size-4",
      },
      lg: {
        track: "data-[orientation=horizontal]:h-2 data-[orientation=vertical]:w-2",
        thumb: "size-5",
      },
    },
    tone: { neutral: {}, success: {}, warning: {}, info: {}, destructive: {} },
    glow: { true: { indicator: "shadow-[0_0_12px_0]" }, false: {} },
    variant: {
      default: {},
      playhead: {},
      bare: {},
    },
    appearance: {
      default: { thumb: "border border-primary bg-background" },
      native: {
        track: "bg-input",
        thumb: "border-0 bg-card shadow-md ring-foreground/5 dark:bg-foreground",
      },
    },
  },
  compoundVariants: [
    {
      tone: "neutral",
      class: { indicator: "bg-primary shadow-primary/50", thumb: "border-primary" },
    },
    {
      tone: "success",
      class: { indicator: "bg-success shadow-success/50", thumb: "border-success" },
    },
    {
      tone: "warning",
      class: { indicator: "bg-warning shadow-warning/50", thumb: "border-warning" },
    },
    { tone: "info", class: { indicator: "bg-info shadow-info/50", thumb: "border-info" } },
    {
      tone: "destructive",
      class: { indicator: "bg-destructive shadow-destructive/50", thumb: "border-destructive" },
    },
    {
      variant: ["playhead", "bare"],
      class: {
        root: "h-full",
        control: "h-full cursor-ew-resize py-0 pointer-coarse:min-h-11",
        track: "h-full! bg-transparent",
        indicator: "hidden",
      },
    },
    {
      variant: "playhead",
      class: {
        thumb:
          "h-full! w-0.5! rounded-full border-0 bg-foreground shadow-none data-dragging:scale-100",
      },
    },
    {
      variant: "bare",
      class: {
        thumb:
          "group/slider-thumb size-auto! border-0 bg-transparent shadow-none data-dragging:scale-100",
      },
    },
  ],
  defaultVariants: { size: "default", appearance: "default", tone: "neutral", variant: "default" },
});

type SliderProps = ComponentProps<typeof SliderPrimitive> &
  Omit<VariantProps<typeof slider>, "glow"> & {
    glow?: boolean;
    thumbProps?: Readonly<{
      "aria-label"?: string;
      getAriaLabel?: (index: number) => string;
    }>;
    renderThumb?: (index: number) => ReactNode;
  };

export function Slider({
  appearance: appearanceProp,
  size: sizeProp,
  tone = "neutral",
  glow = false,
  variant = "default",
  thumbProps,
  renderThumb,
  className,
  children,
  ...props
}: SliderProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useChoiceSize(sizeProp);
  const styles = slider({ appearance, size, tone, glow, variant });
  const values = props.value ?? props.defaultValue ?? 0;
  const thumbs = Array.isArray(values) ? values.length : 1;
  return (
    <SliderPrimitive
      data-appearance={appearance}
      data-size={size}
      data-tone={tone}
      data-variant={variant}
      className={(state) => {
        return styles.root({ className: resolveClassName(className, state) });
      }}
      {...props}
    >
      {(state) => {
        return (
          <>
            <SliderControl className={styles.control()}>
              <SliderTrack className={styles.track()}>
                <SliderIndicator className={styles.indicator()} />
                {Array.from({ length: thumbs }, (_, index) => {
                  return (
                    <SliderThumb
                      key={index}
                      index={index}
                      className={styles.thumb()}
                      aria-label={thumbProps?.getAriaLabel?.(index) ?? thumbProps?.["aria-label"]}
                    >
                      {renderThumb?.(index)}
                    </SliderThumb>
                  );
                })}
              </SliderTrack>
            </SliderControl>
            {typeof children === "function" ? children(state) : children}
          </>
        );
      }}
    </SliderPrimitive>
  );
}
