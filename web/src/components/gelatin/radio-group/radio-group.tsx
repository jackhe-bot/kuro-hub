import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { cn } from "@/components/gelatin/styles/cn";
import type { ChoiceSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { RadioGroup as RadioGroupPrimitive } from "@ui-sdk/react/radio";
import type { ComponentProps } from "react";

type RadioGroupProps = ComponentProps<typeof RadioGroupPrimitive> & {
  size?: ChoiceSize;
  appearance?: Appearance;
};

export function RadioGroup({ size, appearance, className, ...props }: RadioGroupProps) {
  return (
    <ControlsProvider size={size} appearance={appearance}>
      <RadioGroupPrimitive
        className={(state) => {
          return cn("grid gap-3", resolveClassName(className, state));
        }}
        {...props}
      />
    </ControlsProvider>
  );
}
