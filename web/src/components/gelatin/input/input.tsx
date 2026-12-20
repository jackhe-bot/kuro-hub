import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import { autofill } from "@/components/gelatin/styles/autofill";
import { controlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { textControl } from "@/components/gelatin/styles/text-control";
import { tv } from "@/components/gelatin/styles/tv";
import { Input as InputPrimitive } from "@ui-sdk/react/input";
import type { ComponentProps } from "react";
import type { VariantProps } from "tailwind-variants/config";

const input = tv({
  extend: textControl,
  base: [
    "py-1",
    "file:inline-flex file:h-full file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground",
  ],
  variants: {
    rounded: { default: "", full: "" },
  },
  compoundVariants: [{ rounded: "full", className: "rounded-full" }],
});

type InputProps = Omit<ComponentProps<typeof InputPrimitive>, "size"> & VariantProps<typeof input>;

export function Input({
  appearance: appearanceProp,
  size: sizeProp,
  rounded,
  className,
  autoComplete,
  ...props
}: InputProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  return (
    <InputPrimitive
      data-appearance={appearance}
      data-size={size}
      className={(state) => {
        return input({
          appearance,
          size,
          rounded,
          className: [controlSize({ size }), resolveClassName(className, state)],
        });
      }}
      {...autofill(autoComplete)}
      {...props}
    />
  );
}
