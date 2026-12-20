import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { textControl } from "@/components/gelatin/styles/text-control";
import { tv } from "@/components/gelatin/styles/tv";
import { Textarea as TextareaPrimitive } from "@ui-sdk/react/textarea";
import type { ComponentProps } from "react";
import type { VariantProps } from "tailwind-variants/config";

const textarea = tv({
  extend: textControl,
  base: "flex max-h-60 min-h-16",
  variants: {
    size: {
      xs: "py-1 text-xs",
      sm: "py-1.5",
      default: "py-2",
      lg: "py-2.5",
      xl: "py-3 text-base",
    },
    autoResize: { true: "field-sizing-content resize-none", false: "" },
  },
});

type TextareaProps = ComponentProps<typeof TextareaPrimitive> &
  Omit<VariantProps<typeof textarea>, "lines">;

export function Textarea({
  appearance: appearanceProp,
  size: sizeProp,
  className,
  autoResize = true,
  ...props
}: TextareaProps) {
  const appearance = useAppearance(appearanceProp);
  const size = useControlSize(sizeProp);
  return (
    <TextareaPrimitive
      autoResize={autoResize}
      data-appearance={appearance}
      data-size={size}
      className={(state) => {
        return textarea({
          appearance,
          size,
          lines: "many",
          autoResize,
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
