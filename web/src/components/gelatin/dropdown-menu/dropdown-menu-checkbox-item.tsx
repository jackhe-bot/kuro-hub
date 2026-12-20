import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { menuIndicator } from "@/components/gelatin/styles/menu-indicator";
import { menuItem } from "@/components/gelatin/styles/menu-item";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CheckIcon, MinusIcon } from "@phosphor-icons/react/ssr";
import {
  MenuCheckboxItem as DropdownMenuCheckboxItemPrimitive,
  MenuItemIndicator,
} from "@ui-sdk/react/menu";
import { type ComponentProps, useId } from "react";

import { useFilteredOut } from "./dropdown-menu-filter-context";

type DropdownMenuCheckboxItemProps = Omit<
  ComponentProps<typeof DropdownMenuCheckboxItemPrimitive>,
  "value"
> & {
  value?: string;
  indicator?: "check" | "switch";
  indeterminate?: boolean;
  appearance?: Appearance;
  size?: ControlSize;
};

export function DropdownMenuCheckboxItem({
  indicator = "check",
  indeterminate = false,
  value,
  appearance: appearanceProp,
  size: sizeProp,
  className,
  children,
  ...props
}: DropdownMenuCheckboxItemProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  const slots = menuIndicator();
  const id = useId();
  const filteredOut = useFilteredOut(
    props.label ?? (typeof children === "string" ? children : undefined),
  );
  if (filteredOut) {
    return null;
  }
  return (
    <DropdownMenuCheckboxItemPrimitive
      value={value ?? id}
      data-indicator={indicator}
      data-indeterminate={indeterminate ? "" : undefined}
      {...(indeterminate ? { render: <div aria-checked="mixed" /> } : {})}
      className={(state) => {
        return menuItem({
          appearance,
          size,
          indicator: indicator === "check" ? "start" : "none",
          className: ["group/menu-choice", resolveClassName(className, state)],
        });
      }}
      {...props}
    >
      {(state) => {
        const content = typeof children === "function" ? children(state) : children;
        if (indicator === "switch") {
          return (
            <>
              {content}
              <span aria-hidden data-slot="menu-item-switch" className={slots.switch()}>
                <span className={slots.thumb()} />
              </span>
            </>
          );
        }
        return (
          <>
            <MenuItemIndicator keepMounted className={slots.start()}>
              <CheckIcon weight="bold" className="size-3.5 text-foreground" />
            </MenuItemIndicator>
            <span
              aria-hidden
              data-slot="menu-item-mixed"
              data-unchecked={indeterminate ? undefined : ""}
              className={slots.start()}
            >
              <MinusIcon weight="bold" className="size-3.5 text-foreground" />
            </span>
            {content}
          </>
        );
      }}
    </DropdownMenuCheckboxItemPrimitive>
  );
}
