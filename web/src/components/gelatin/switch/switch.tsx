"use client";

import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useChoiceSize } from "@/components/gelatin/controls/use-choice-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { Switch as SwitchPrimitive, SwitchThumb } from "@ui-sdk/react/switch";
import type { ComponentProps } from "react";

import { type SwitchVariantProps, switchVariants } from "./switch-variants";

type SwitchProps = ComponentProps<typeof SwitchPrimitive> & SwitchVariantProps;

export function Switch({
  size: sizeProp,
  appearance: appearanceProp,
  rounded = "full",
  className,
  ...props
}: SwitchProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useChoiceSize(sizeProp);
  const styles = switchVariants({ size, appearance, rounded });
  return (
    <SwitchPrimitive
      data-size={size}
      data-appearance={appearance}
      data-rounded={rounded}
      className={(state) => {
        return styles.root({ className: resolveClassName(className, state) });
      }}
      {...props}
    >
      <SwitchThumb className={styles.thumb()} />
    </SwitchPrimitive>
  );
}
