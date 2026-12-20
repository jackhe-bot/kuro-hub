"use client";

import { type ButtonVariantProps, buttonVariants } from "@/components/gelatin/button/button-variants";
import { useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { CaretDownIcon } from "@phosphor-icons/react/ssr";
import type { StateOf } from "@ui-sdk/core";
import { type PartProps, usePart } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";
import type { VariantProps } from "tailwind-variants/config";

import { spoilerMessages } from "./spoiler-messages";
import { spoiler } from "./spoiler-primitive";

const spoilerTrigger = tv({
  slots: {
    root: "group/spoiler-trigger data-disabled:cursor-not-allowed",
    labels: "grid",
    label:
      "col-start-1 row-start-1 transition-opacity duration-(--duration-fade) ease-(--ease-fade)",
    caret:
      "text-muted-foreground transition-[rotate,color] duration-(--duration-panel) ease-(--ease-panel) group-hover/spoiler-trigger:text-foreground group-data-open/spoiler-trigger:rotate-180",
  },
  variants: {
    align: {
      start: { root: "self-start" },
      center: { root: "self-center" },
      end: { root: "self-end" },
    },
  },
  defaultVariants: { align: "start" },
});

type SpoilerTriggerProps = Omit<
  PartProps<"button", StateOf<typeof spoiler, "trigger">>,
  "children"
> &
  VariantProps<typeof spoilerTrigger> &
  Pick<ButtonVariantProps, "variant" | "size" | "appearance"> & {
    showLabel?: ReactNode;
    hideLabel?: ReactNode;
    children?: ReactNode;
  };

export function SpoilerTrigger({
  showLabel,
  hideLabel,
  align,
  variant = "ghost",
  size = "sm",
  appearance: appearanceProp,
  className,
  children,
  ...props
}: SpoilerTriggerProps) {
  const appearance = useAppearance(appearanceProp);
  const messages = useMessages("spoiler", spoilerMessages);
  const slots = spoilerTrigger({ align });
  const dataProps = {
    "data-variant": variant,
    "data-size": size,
    "data-appearance": appearance,
  } satisfies Record<`data-${string}`, string>;
  return usePart(
    spoiler,
    "trigger",
    {},
    {
      ...dataProps,
      className: (state) => {
        return buttonVariants({
          variant,
          size,
          appearance,
          className: slots.root({ className: resolveClassName(className, state) }),
        });
      },
      children: (state) => {
        return (
          children ?? (
            <>
              <span className={slots.labels()}>
                <span
                  aria-hidden={state.open}
                  className={slots.label({ className: state.open ? "opacity-0" : undefined })}
                >
                  {showLabel ?? messages.showMore}
                </span>
                <span
                  aria-hidden={!state.open}
                  className={slots.label({ className: state.open ? undefined : "opacity-0" })}
                >
                  {hideLabel ?? messages.showLess}
                </span>
              </span>
              <CaretDownIcon aria-hidden className={slots.caret()} />
            </>
          )
        );
      },
      ...props,
    },
    "button",
  );
}
