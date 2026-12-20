import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import { caretTurn } from "@/components/gelatin/styles/caret-turn";
import { controlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { selectTrigger } from "@/components/gelatin/styles/select-trigger";
import { CaretDownIcon } from "@phosphor-icons/react/ssr";
import { SelectTrigger as SelectTriggerPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";
import type { VariantProps } from "tailwind-variants/config";

import { SelectTriggerGroup } from "./select-trigger-group";

type SelectTriggerProps = ComponentProps<typeof SelectTriggerPrimitive> &
  VariantProps<typeof selectTrigger> & {
    showClear?: boolean;
    clearLabel?: string;
  };

export function SelectTrigger({
  size: sizeProp,
  appearance: appearanceProp,
  showClear = false,
  clearLabel,
  className,
  children,
  ...props
}: SelectTriggerProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  return (
    <SelectTriggerGroup showClear={showClear} clearLabel={clearLabel} size={size}>
      <SelectTriggerPrimitive
        data-size={size}
        data-appearance={appearance}
        className={(state) => {
          return selectTrigger({
            size,
            appearance,
            className: [controlSize({ size }), resolveClassName(className, state)],
          });
        }}
        {...props}
      >
        {(state) => {
          return (
            <>
              {typeof children === "function" ? children(state) : children}
              <CaretDownIcon
                aria-hidden
                className={caretTurn({ className: "opacity-60 in-data-readonly:hidden" })}
              />
            </>
          );
        }}
      </SelectTriggerPrimitive>
    </SelectTriggerGroup>
  );
}
