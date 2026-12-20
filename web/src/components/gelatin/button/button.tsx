"use client";

import { Spinner } from "@/components/gelatin/spinner/spinner";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { Button as ButtonPrimitive } from "@ui-sdk/react/button";
import type { ComponentProps } from "react";

import { buttonBusyVariants, type ButtonVariantProps, buttonVariants } from "./button-variants";

type ButtonProps = ComponentProps<typeof ButtonPrimitive> &
  ButtonVariantProps & {
    busy?: boolean;
    spinnerPlacement?: "center" | "start";
  };

function Button({
  variant = "default",
  size: sizeProp,
  appearance: appearanceProp,
  rounded,
  glass,
  busy = false,
  spinnerPlacement = "center",
  disabled,
  focusableWhenDisabled,
  className,
  children,
  ...props
}: ButtonProps) {
  const appearance = useAppearance(appearanceProp);
  const inheritedSize = useControlSize(undefined);
  const size = sizeProp ?? inheritedSize;
  const iconOnly = size.startsWith("icon");
  const placement = iconOnly ? "center" : spinnerPlacement;
  const parts = buttonBusyVariants({ placement });
  return (
    <ButtonPrimitive
      data-variant={variant}
      data-size={size}
      data-appearance={appearance}
      data-glass={variant === "media" ? (glass ?? "dark") : undefined}
      data-loading={busy ? "" : undefined}
      data-spinner={placement}
      aria-busy={busy || undefined}
      disabled={disabled === true || busy}
      focusableWhenDisabled={focusableWhenDisabled === true || busy}
      className={(state) => {
        return buttonVariants({
          variant,
          size,
          appearance,
          rounded,
          glass,
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    >
      {(state) => {
        const content = typeof children === "function" ? children(state) : children;
        if (!busy && !state.pending) {
          return content;
        }
        const spinner = (
          <Spinner
            aria-hidden
            appearance={appearance}
            size={size === "xs" || size === "icon-xs" ? "sm" : "default"}
            className={parts.spinner()}
          />
        );
        return placement === "start" ? (
          <>
            {spinner}
            {content}
          </>
        ) : (
          <>
            {spinner}
            <span data-slot="button-label" className={parts.label()}>
              {content}
            </span>
          </>
        );
      }}
    </ButtonPrimitive>
  );
}

export { Button, type ButtonProps };
