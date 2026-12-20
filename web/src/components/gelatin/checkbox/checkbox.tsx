"use client";

import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useChoiceSize } from "@/components/gelatin/controls/use-choice-size";
import { checkboxControl } from "@/components/gelatin/styles/checkbox-control";
import { choiceIndicator } from "@/components/gelatin/styles/choice-control";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { Checkbox as CheckboxPrimitive, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import type { ComponentProps } from "react";
import type { VariantProps } from "tailwind-variants/config";

import { CheckMark } from "./check-mark";

type CheckboxProps = ComponentProps<typeof CheckboxPrimitive> &
  VariantProps<typeof checkboxControl>;

export function Checkbox({
  appearance: appearanceProp,
  size: sizeProp,
  className,
  ...props
}: CheckboxProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useChoiceSize(sizeProp);
  return (
    <CheckboxPrimitive
      data-appearance={appearance}
      data-size={size}
      className={(state) => {
        return checkboxControl({
          appearance,
          size,
          className: ["data-readonly:cursor-default", resolveClassName(className, state)],
        });
      }}
      {...props}
    >
      <CheckboxIndicator className={choiceIndicator()}>
        {(state) => {
          return <CheckMark state={state.indeterminate ? "mixed" : "checked"} />;
        }}
      </CheckboxIndicator>
    </CheckboxPrimitive>
  );
}
