import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { listItem } from "@/components/gelatin/styles/list-item";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CheckIcon } from "@phosphor-icons/react/ssr";
import { SelectItem as SelectItemPrimitive, SelectItemIndicator } from "@ui-sdk/react/select";
import type { ComponentProps, ReactNode } from "react";

import { SelectItemText } from "./select-item-text";

type SelectItemProps = ComponentProps<typeof SelectItemPrimitive> & {
  appearance?: Appearance;
  size?: ControlSize;
};

export function SelectItem({
  appearance: appearanceProp,
  size: sizeProp,
  className,
  children,
  ...props
}: SelectItemProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  return (
    <SelectItemPrimitive
      className={(state) => {
        return listItem({ appearance, size, className: resolveClassName(className, state) });
      }}
      {...props}
    >
      {(state) => {
        const content: ReactNode = typeof children === "function" ? children(state) : children;
        return (
          <>
            {typeof content === "string" || typeof content === "number" ? (
              <SelectItemText>{content}</SelectItemText>
            ) : (
              content
            )}
            <SelectItemIndicator className="absolute end-2 flex size-3.5 items-center justify-center">
              <CheckIcon aria-hidden weight="bold" className="size-3.5 text-foreground" />
            </SelectItemIndicator>
          </>
        );
      }}
    </SelectItemPrimitive>
  );
}
