import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { tv } from "@/components/gelatin/styles/tv";
import type { ReactNode } from "react";

import { SelectClear } from "./select-clear";

const selectTriggerGroup = tv({
  slots: {
    group: "relative inline-flex in-data-[slot=field]:w-full",
    clear: "absolute top-1/2 -translate-y-1/2",
  },
  variants: {
    size: {
      xs: {
        group: "[&_[data-slot=select-value]]:pe-6",
        clear: "end-7 size-5 [&_svg]:size-3",
      },
      sm: {
        group: "[&_[data-slot=select-value]]:pe-7",
        clear: "end-[34px] size-6 [&_svg]:size-3.5",
      },
      default: {
        group: "[&_[data-slot=select-value]]:pe-7",
        clear: "end-9 size-6 [&_svg]:size-4",
      },
      lg: {
        group: "[&_[data-slot=select-value]]:pe-8",
        clear: "end-[38px] size-7 [&_svg]:size-4",
      },
      xl: {
        group: "[&_[data-slot=select-value]]:pe-9",
        clear: "end-11 size-8 [&_svg]:size-5",
      },
    },
  },
  defaultVariants: { size: "default" },
});

type SelectTriggerGroupProps = Readonly<{
  showClear: boolean;
  clearLabel: string | undefined;
  size: ControlSize;
  children: ReactNode;
}>;

export function SelectTriggerGroup({
  showClear,
  clearLabel,
  size,
  children,
}: SelectTriggerGroupProps) {
  if (!showClear) {
    return children;
  }
  const slots = selectTriggerGroup({ size });
  return (
    <div data-slot="select-trigger-group" className={slots.group()}>
      {children}
      <SelectClear aria-label={clearLabel} className={slots.clear()} />
    </div>
  );
}
