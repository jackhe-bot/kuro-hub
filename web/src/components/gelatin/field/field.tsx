"use client";

import {
  controlOf,
  type FieldValidationMode,
  revealValidity,
} from "@/components/gelatin/controls/field-validation";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { Field as FieldPrimitive } from "@ui-sdk/react/field";
import { mergeProps } from "@ui-sdk/react/primitive";
import { type ComponentProps, type FocusEvent, type SyntheticEvent, use } from "react";
import type { VariantProps } from "tailwind-variants/config";

import { FieldValidationModeContext } from "./field-validation-mode-context";

const field = tv({
  base: "group/field flex w-full gap-3 data-invalid:text-destructive",
  variants: {
    orientation: {
      vertical: "flex-col *:not-[[popover]]:w-full [&>.sr-only]:w-auto",
      horizontal: [
        "flex-row items-center [&>[data-slot=field-label]]:flex-auto",
        "has-[>[data-slot=field-content]]:items-start has-[>[data-slot=field-content]]:[&>[role=checkbox],[role=radio],[role=switch]]:mt-px",
      ],
      responsive: [
        "flex-col *:not-[[popover]]:w-full @md/field-group:flex-row @md/field-group:items-center @md/field-group:*:not-[[popover]]:w-auto [&>.sr-only]:w-auto",
        "@md/field-group:[&>[data-slot=field-label]]:flex-auto",
        "@md/field-group:has-[>[data-slot=field-content]]:items-start",
      ],
    },
  },
  defaultVariants: { orientation: "vertical" },
});

type FieldProps = ComponentProps<typeof FieldPrimitive> &
  VariantProps<typeof field> & {
    validationMode?: FieldValidationMode;
  };

export function Field({
  orientation = "vertical",
  validationMode,
  className,
  ...props
}: FieldProps) {
  const formMode = use(FieldValidationModeContext);
  const mode = validationMode ?? formMode ?? "onSubmit";
  const own = {
    onInput: (event: SyntheticEvent<HTMLDivElement>) => {
      const control = controlOf(event.currentTarget, event.target);
      if (mode === "onChange" && control !== null) {
        revealValidity(control, true);
      }
    },
    onBlur: (event: FocusEvent<HTMLDivElement>) => {
      const control = controlOf(event.currentTarget, event.target);
      if (mode !== "onBlur" || control === null) {
        return;
      }
      const next = event.relatedTarget;
      if (next instanceof Node && event.currentTarget.contains(next)) {
        return;
      }
      setTimeout(() => {
        if (control.isConnected) {
          revealValidity(control, true);
        }
      }, 0);
    },
  };
  return (
    <FieldPrimitive
      data-orientation={orientation}
      data-validation-mode={mode}
      className={(state) => {
        return field({ orientation, className: resolveClassName(className, state) });
      }}
      {...mergeProps(own, props)}
    />
  );
}
