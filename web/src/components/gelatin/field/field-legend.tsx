import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { FieldLegend as FieldLegendPrimitive } from "@ui-sdk/react/field";
import type { ComponentProps } from "react";
import type { VariantProps } from "tailwind-variants/config";

const fieldLegend = tv({
  base: "mb-3 font-medium",
  variants: {
    variant: {
      legend: "text-base",
      label: "text-sm",
    },
  },
  defaultVariants: { variant: "legend" },
});

type FieldLegendProps = ComponentProps<typeof FieldLegendPrimitive> &
  VariantProps<typeof fieldLegend>;

export function FieldLegend({ variant = "legend", className, ...props }: FieldLegendProps) {
  return (
    <FieldLegendPrimitive
      data-variant={variant}
      className={(state) => {
        return fieldLegend({ variant, className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
