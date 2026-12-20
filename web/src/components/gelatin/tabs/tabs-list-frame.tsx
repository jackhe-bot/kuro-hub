"use client";

import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { segmentedTrack } from "@/components/gelatin/styles/segmented-track";
import { tv } from "@/components/gelatin/styles/tv";
import { TabsIndicator, TabsList as TabsListPrimitive } from "@ui-sdk/react/tabs";
import type { ComponentProps, ReactElement, ReactNode } from "react";

const tabsList = tv({
  extend: segmentedTrack,
  slots: {
    track: [
      "group/tabs-list hit-area-row group-data-[orientation=vertical]/tabs:h-fit group-data-[orientation=vertical]/tabs:flex-col group-data-[orientation=vertical]/tabs:hit-area-column",
    ],
    indicator:
      "[--indicator-height:var(--active-tab-height)] [--indicator-left:var(--active-tab-left)] [--indicator-top:var(--active-tab-top)] [--indicator-width:var(--active-tab-width)] group-data-reordering/tabs-list:opacity-0 group-data-reordering/tabs-list:transition-none",
  },
  variants: {
    variant: {
      default: {},
      line: {
        track: [
          "gap-1 rounded-none bg-transparent before:pointer-events-none before:absolute before:bg-border",
          "group-data-[orientation=horizontal]/tabs:before:inset-x-0 group-data-[orientation=horizontal]/tabs:before:bottom-0 group-data-[orientation=horizontal]/tabs:before:h-px",
          "group-data-[orientation=vertical]/tabs:before:inset-y-0 group-data-[orientation=vertical]/tabs:before:end-0 group-data-[orientation=vertical]/tabs:before:w-px",
        ],
        indicator: [
          "rounded-full bg-foreground shadow-none dark:border-0 dark:bg-foreground",
          "group-data-[orientation=horizontal]/tabs:h-0.5 group-data-[orientation=horizontal]/tabs:translate-y-[calc(var(--active-tab-top)+var(--active-tab-height)+1px)]",
          "group-data-[orientation=vertical]/tabs:w-0.5 group-data-[orientation=vertical]/tabs:translate-x-[calc(var(--active-tab-left)+var(--active-tab-width)+1px)] group-data-[orientation=vertical]/tabs:rtl:translate-x-[calc(var(--active-tab-left)-3px)]",
        ],
      },
    },
    size: {
      sm: { track: "group-data-[orientation=horizontal]/tabs:h-8" },
      default: { track: "group-data-[orientation=horizontal]/tabs:h-9" },
      lg: { track: "group-data-[orientation=horizontal]/tabs:h-10" },
    },
    rounded: {
      default: {},
      full: { track: "rounded-full", indicator: "rounded-full" },
    },
  },
  compoundVariants: [{ variant: "line", rounded: "full", className: { track: "rounded-none" } }],
  defaultVariants: { variant: "default", size: "default", rounded: "default" },
});

export type TabsListFrameProps = Omit<ComponentProps<typeof TabsListPrimitive>, "children"> & {
  variant?: "default" | "line";
  size?: "sm" | "default" | "lg";
  rounded?: "default" | "full";
  appearance?: Appearance;
  children?: ReactNode;
  renderRoot?: (indicator: ReactElement) => ReactElement;
};

export function TabsListFrame({
  variant = "default",
  size = "default",
  rounded = "default",
  appearance: appearanceProp,
  className,
  children,
  renderRoot,
  ...props
}: TabsListFrameProps) {
  const appearance = useAppearance(appearanceProp);
  const slots = tabsList({ variant, size, rounded, appearance });
  return (
    <TabsListPrimitive
      data-variant={variant}
      data-size={size}
      data-rounded={rounded}
      data-appearance={appearance}
      className={(state) => {
        return slots.track({ className: resolveClassName(className, state) });
      }}
      render={renderRoot?.(<TabsIndicator className={slots.indicator()} />)}
      {...props}
    >
      {renderRoot === undefined ? <TabsIndicator className={slots.indicator()} /> : null}
      {children}
    </TabsListPrimitive>
  );
}
