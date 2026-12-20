"use client";

import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useChoiceSize } from "@/components/gelatin/controls/use-choice-size";
import { choiceControl, choiceIndicator } from "@/components/gelatin/styles/choice-control";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { Radio, RadioIndicator } from "@ui-sdk/react/radio";
import type { ComponentProps } from "react";
import type { VariantProps } from "tailwind-variants/config";

const radioGroupItem = tv({
  extend: choiceControl,
  base: "aspect-square rounded-full data-checked:border-primary data-checked:bg-primary data-readonly:cursor-default",
  variants: {
    size: {
      sm: "*:size-[5px]",
      default: "*:size-1.5",
      lg: "*:size-2",
    },
  },
});

type RadioGroupItemProps = ComponentProps<typeof Radio> & VariantProps<typeof radioGroupItem>;

export function RadioGroupItem({
  appearance: appearanceProp,
  size: sizeProp,
  className,
  ...props
}: RadioGroupItemProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useChoiceSize(sizeProp);
  return (
    <Radio
      data-appearance={appearance}
      data-size={size}
      className={(state) => {
        return radioGroupItem({ appearance, size, className: resolveClassName(className, state) });
      }}
      {...props}
    >
      <RadioIndicator
        className={choiceIndicator({
          className: "rounded-full bg-primary-foreground data-starting-style:scale-150",
        })}
      />
    </Radio>
  );
}
