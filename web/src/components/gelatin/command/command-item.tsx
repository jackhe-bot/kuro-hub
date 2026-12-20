import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import { menuItem } from "@/components/gelatin/styles/menu-item";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CommandItem as CommandItemPrimitive } from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

type CommandItemProps = ComponentProps<typeof CommandItemPrimitive>;

export function CommandItem({ className, ...props }: CommandItemProps) {
  const appearance = useAppearance(undefined);
  const size = useControlSize(undefined);
  return (
    <CommandItemPrimitive
      className={(state) => {
        return menuItem({
          appearance,
          size,
          className: [
            "cursor-pointer data-pending:opacity-60",
            "in-data-[presentation=sheet]:not-active:data-highlighted:bg-transparent",
            resolveClassName(className, state),
          ],
        });
      }}
      {...props}
    />
  );
}
