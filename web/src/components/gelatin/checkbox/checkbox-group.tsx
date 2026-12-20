import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { cn } from "@/components/gelatin/styles/cn";
import type { ChoiceSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CheckboxGroup as CheckboxGroupPrimitive } from "@ui-sdk/react/checkbox";
import type { ComponentProps } from "react";

type CheckboxGroupProps = ComponentProps<typeof CheckboxGroupPrimitive> & {
  size?: ChoiceSize;
  appearance?: Appearance;
};

export function CheckboxGroup({ size, appearance, className, ...props }: CheckboxGroupProps) {
  return (
    <ControlsProvider size={size} appearance={appearance}>
      <CheckboxGroupPrimitive
        className={(state) => {
          return cn("flex flex-col gap-3", resolveClassName(className, state));
        }}
        {...props}
      />
    </ControlsProvider>
  );
}
