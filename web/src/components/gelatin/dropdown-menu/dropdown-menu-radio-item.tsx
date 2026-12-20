import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { menuIndicator } from "@/components/gelatin/styles/menu-indicator";
import { menuItem } from "@/components/gelatin/styles/menu-item";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CheckIcon, CircleIcon } from "@phosphor-icons/react/ssr";
import {
  MenuRadioItem as DropdownMenuRadioItemPrimitive,
  MenuItemIndicator,
} from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

import { useFilteredOut } from "./dropdown-menu-filter-context";

type DropdownMenuRadioItemProps = ComponentProps<typeof DropdownMenuRadioItemPrimitive> & {
  indicator?: "dot" | "end-check";
  appearance?: Appearance;
  size?: ControlSize;
};

export function DropdownMenuRadioItem({
  indicator = "dot",
  appearance: appearanceProp,
  size: sizeProp,
  className,
  children,
  ...props
}: DropdownMenuRadioItemProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  const slots = menuIndicator();
  const filteredOut = useFilteredOut(
    props.label ?? (typeof children === "string" ? children : undefined),
  );
  if (filteredOut) {
    return null;
  }
  return (
    <DropdownMenuRadioItemPrimitive
      data-indicator={indicator}
      className={(state) => {
        return menuItem({
          appearance,
          size,
          indicator: indicator === "dot" ? "start" : "none",
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    >
      {(state) => {
        const content = typeof children === "function" ? children(state) : children;
        return indicator === "end-check" ? (
          <>
            {content}
            <MenuItemIndicator keepMounted className={slots.end()}>
              <CheckIcon weight="bold" className="size-3.5 text-foreground" />
            </MenuItemIndicator>
          </>
        ) : (
          <>
            <MenuItemIndicator keepMounted className={slots.start()}>
              <CircleIcon weight="fill" className="size-2 text-foreground" />
            </MenuItemIndicator>
            {content}
          </>
        );
      }}
    </DropdownMenuRadioItemPrimitive>
  );
}
