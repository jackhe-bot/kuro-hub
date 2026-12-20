"use client";

import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

const buttonGroup = tv({
  base: [
    "m-0 flex w-fit min-w-0 items-stretch border-0 p-0",
    "*:focus-visible:relative *:focus-visible:z-10 *:has-focus-visible:relative *:has-focus-visible:z-10",
    "*:hover:z-10 *:aria-invalid:z-10",
    "has-[>[data-slot=button-group]]:gap-2 [&>[data-slot=select-trigger][class~=w-full]]:w-fit [&>input]:flex-1",
    "disabled:opacity-50 [&:disabled>[data-slot]]:opacity-100",
  ],
  variants: {
    orientation: {
      horizontal:
        "hit-area-row [&>:not([popover]):has(~:not([popover]))]:rounded-e-none [&>:not([popover])~:not([popover])]:rounded-s-none",
      vertical:
        "flex-col hit-area-column [&>:not([popover]):has(~:not([popover]))]:rounded-b-none [&>:not([popover])~:not([popover])]:rounded-t-none",
    },
    appearance: {
      default: "",
      native: "gap-px [&>[data-part=button-group-separator]]:hidden",
    },
  },
  compoundVariants: [
    {
      appearance: "default",
      orientation: "horizontal",
      className: [
        "[&>:not([popover])~:not([popover],[data-part=button-group-separator],[data-part=button-group-separator]+*,[data-slot=button-group])]:-ms-px [&>:not([popover])~:not([popover],[data-part=button-group-separator],[data-part=button-group-separator]+*,[data-slot=button-group])]:bg-clip-padding",
        "[&>:not([popover])~:not([popover],[data-part=button-group-separator],[data-part=button-group-separator]+*,[data-slot=button-group],:focus-visible,:focus-within,:hover,[aria-invalid=true])]:border-s-transparent",
      ],
    },
    {
      appearance: "default",
      orientation: "vertical",
      className: [
        "[&>:not([popover])~:not([popover],[data-part=button-group-separator],[data-part=button-group-separator]+*,[data-slot=button-group])]:-mt-px [&>:not([popover])~:not([popover],[data-part=button-group-separator],[data-part=button-group-separator]+*,[data-slot=button-group])]:bg-clip-padding",
        "[&>:not([popover])~:not([popover],[data-part=button-group-separator],[data-part=button-group-separator]+*,[data-slot=button-group],:focus-visible,:focus-within,:hover,[aria-invalid=true])]:border-t-transparent",
      ],
    },
  ],
  defaultVariants: { orientation: "horizontal", appearance: "default" },
});

type ButtonGroupProps = PartProps<"fieldset"> & {
  orientation?: "horizontal" | "vertical";
  appearance?: Appearance;
  size?: ControlSize;
  disabled?: boolean;
};

export function ButtonGroup({
  orientation = "horizontal",
  appearance: appearanceProp,
  size,
  disabled,
  className,
  render,
  ...props
}: ButtonGroupProps) {
  const appearance = useAppearance(appearanceProp);
  return (
    <ControlsProvider appearance={appearance} size={size}>
      {renderElement(
        "fieldset",
        {
          ...props,
          disabled,
          "data-slot": "button-group",
          "data-orientation": orientation,
          "data-appearance": appearance,
          className: buttonGroup({
            orientation,
            appearance,
            className: resolveClassName(className, {}),
          }),
        },
        render,
      )}
    </ControlsProvider>
  );
}
