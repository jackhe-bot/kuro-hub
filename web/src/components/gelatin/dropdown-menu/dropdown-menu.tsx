import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { Menu as DropdownMenuPrimitive } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

type DropdownMenuProps = ComponentProps<typeof DropdownMenuPrimitive> & {
  size?: ControlSize;
};

export function DropdownMenu({ size = "sm", presentation = "auto", ...props }: DropdownMenuProps) {
  return (
    <ControlsProvider size={size}>
      <DropdownMenuPrimitive presentation={presentation} {...props} />
    </ControlsProvider>
  );
}
